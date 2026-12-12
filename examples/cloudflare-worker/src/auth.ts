import { DurableObject } from 'cloudflare:workers';
import { Failure } from './failure';

const browserCookie = '__Host-ytm_session';
const flowCookie = '__Host-ytm_login';
const scope = 'https://www.googleapis.com/auth/youtube.readonly';
const callbackPath = '/api/auth/google/callback';
const keyPattern = /^[\w-]{43}$/;
const clientToken = /^ytm_v1\.([\w-]{43})\.([\w-]{43})$/;
const encoder = new TextEncoder();
type Grant = { encrypted: string; expires: number };
type Kind = 'browser' | 'api';

// One SQLite-backed object per sign-in. The decryption key is held by the
// caller, never persisted in the object. Only one API credential is current.
export class MusicSession extends DurableObject<Bindings> {
  async create(grant: Grant) {
    await Promise.all([
      this.ctx.storage.put('browser', grant),
      this.ctx.storage.setAlarm(grant.expires)
    ]);
  }

  async read(kind: Kind) {
    const grant = await this.ctx.storage.get<Grant>(kind);
    return grant && grant.expires > Date.now() ? grant : null;
  }

  async issue(grant: Grant) {
    return this.ctx.storage.transaction(async txn => {
      const browser = await txn.get<Grant>('browser');
      if (!browser || browser.expires < grant.expires || grant.expires <= Date.now()) return false;
      await txn.put('api', grant);
      return true;
    });
  }

  async revoke() { await this.ctx.storage.delete('api'); }
  async close() { await this.ctx.storage.deleteAll(); }
  async alarm() { await this.close(); }
}

function b64(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/, '');
}
function un64(s: string) {
  return Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')), c => c.charCodeAt(0));
}
function random() { return b64(crypto.getRandomValues(new Uint8Array(32))); }
async function digest(value: string) {
  return b64(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(value))));
}
function key(secret: string) {
  return crypto.subtle.importKey('raw', un64(secret), 'AES-GCM', false, ['encrypt','decrypt']);
}
function context(id: string, kind: Kind, expires: number) {
  return encoder.encode([id,kind,expires].join('/'));
}
async function seal(id: string, secret: string, kind: Kind, expires: number, token: string): Promise<Grant> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const buffer = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:context(id,kind,expires)},
    await key(secret), encoder.encode(token));
  return { expires, encrypted: b64(iv) + '.' + b64(new Uint8Array(buffer)) };
}
async function open(env: Bindings, id: string, secret: string, kind: Kind) {
  const stub = env.AUTH_SESSIONS.getByName(id);
  const grant = await stub.read(kind);
  if (!grant) return null;
  const [iv,data] = grant.encrypted.split('.');
  try {
    const bytes = await crypto.subtle.decrypt({
      name:'AES-GCM', iv:un64(iv),additionalData:context(id,kind,grant.expires)
    },await key(secret),un64(data));
    return { id, stub, token: new TextDecoder().decode(bytes), expires: grant.expires };
  } catch { return null; }
}
function cookie(req: Request, name: string) {
  return (req.headers.get('Cookie') ?? '').split(';').map(s=>s.trim())
    .find(s=>s.startsWith(name+'='))?.slice(name.length+1);
}
function setCookie(name: string, value: string, seconds: number) {
  return name + '=' + value + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + seconds;
}
function enabled(env: Bindings) {
  return !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.AUTH_SESSIONS);
}
function sameSite(req: Request, env: Bindings) {
  const origin = req.headers.get('Origin');
  const site = req.headers.get('Sec-Fetch-Site');
  return new URL(req.url).origin === env.AUTH_ORIGIN
    && (!origin || origin === env.AUTH_ORIGIN)
    && (!site || site === 'same-origin' || site === 'none');
}
async function browser(req: Request, env: Bindings, callback = false) {
  const secret = cookie(req, browserCookie);
  if (!enabled(env) || !secret || !keyPattern.test(secret) || (!callback && !sameSite(req,env))) return null;
  return open(env, await digest(secret), secret, 'browser');
}

export function isSessionKey(key: string) { return clientToken.test(key); }

// Explicit API credentials take priority. A web login can never become an admin.
export async function googleCredential(req: Request, env: Bindings, bearer: string) {
  const direct = req.headers.get('X-Google-Access-Token');
  if (direct !== null) {
    // Only a backend that already holds a user's short-lived OAuth access token
    // should use this header. Do not accept browser forms or Google cookies.
    if (req.headers.has('Origin') || req.headers.has('Sec-Fetch-Site') || !/^[\w.~+\/=-]{20,4096}$/.test(direct)
      || isSessionKey(bearer) || new URL(req.url).protocol !== 'https:') {
      throw new Failure(400,'INVALID_GOOGLE_AUTH','请在服务端通过 HTTPS 提供 OAuth 访问令牌。');
    }
    return direct;
  }
  const match = bearer.match(clientToken);
  if (match) {
    const record = enabled(env) && await open(env, match[1], match[2], 'api');
    if (!record) throw new Failure(401,'SESSION_EXPIRED','API 登录授权已失效。');
    return record.token;
  }
  if (req.headers.has('Authorization')) return undefined;
  return (await browser(req,env))?.token;
}

function loginError() {
  return new Failure(503,'OAUTH_NOT_CONFIGURED','站点尚未配置 Google OAuth 客户端。');
}
function redirect(location: string, cookies: string[]) {
  const out = new Headers({Location: location, 'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'});
  for (const c of cookies) out.append('Set-Cookie', c);
  return new Response(null, { status:303, headers:out });
}
const success = (data: unknown) => Response.json({ok:true,data});
function state(flow: string,env: Bindings) {
  return digest('ytm-oauth/' + env.AUTH_ORIGIN + '/' + env.GOOGLE_CLIENT_ID + '/' + flow);
}
async function login(req: Request, env: Bindings) {
  if (!enabled(env)) throw loginError();
  if (!sameSite(req,env)) throw new Failure(403,'ORIGIN_REQUIRED','请从本站发起登录。');
  const verifier = random();
  const flow = Date.now()+'.'+verifier;
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID!, redirect_uri: env.AUTH_ORIGIN+callbackPath,
    scope, access_type:'online', response_type:'code', prompt:'select_account',
    state: await state(flow,env), code_challenge: await digest(verifier), code_challenge_method:'S256'
  });
  return redirect('https://accounts.google.com/o/oauth2/v2/auth?'+params,[setCookie(flowCookie,flow,600)]);
}

async function callback(req: Request, env: Bindings) {
  if (!enabled(env)) throw loginError();
  const q = new URL(req.url).searchParams;
  const flow = cookie(req,flowCookie) ?? '';
  const [timestamp,verifier] = flow.split('.');
  const age = Date.now()-Number(timestamp);
  if (!/^\d{13}\.[\w-]{43}$/.test(flow) || age<0 || age>600_000 || q.getAll('state').length!==1 ||
    q.get('state')!==await state(flow,env)) {
    throw new Failure(400,'BAD_STATE','授权请求已过期或不匹配，请从本站重新登录。');
  }
  const cookies = [setCookie(flowCookie,'',0)];
  const back = (status: string) => redirect(env.AUTH_ORIGIN+'/#auth/'+status,cookies);
  if (q.has('error')) return back('cancelled');
  const code = q.get('code');
  if (!code || code.length>4096 || q.getAll('code').length!==1) return back('failed');
  let data: { access_token?: string; expires_in?: number; scope?: string; token_type?: string };
  try {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method:'POST', redirect:'manual', signal:AbortSignal.timeout(15000),
      body: new URLSearchParams({ grant_type:'authorization_code', code, code_verifier: verifier,
        client_id:env.GOOGLE_CLIENT_ID!,client_secret:env.GOOGLE_CLIENT_SECRET!,redirect_uri:env.AUTH_ORIGIN+callbackPath })
    });
    if (!res.ok) { await res.body?.cancel(); return back('failed'); }
    data = await res.json();
  } catch { return back('failed'); }
  if (!data.scope?.split(' ').includes(scope)) return back('denied');
  if (data.token_type?.toLowerCase()!=='bearer' || !data.access_token || data.access_token.length>4096 ||
    !Number.isSafeInteger(data.expires_in) || data.expires_in! <= 60) return back('failed');
  const seconds = Math.min(3600,data.expires_in!-60);
  const previous = await browser(req,env,true);
  if (previous) await previous.stub.close();
  const secret = random();
  const id = await digest(secret);
  await env.AUTH_SESSIONS.getByName(id).create(await seal(id,secret,'browser',Date.now()+seconds*1000,data.access_token));
  cookies.push(setCookie(browserCookie,secret,seconds));
  return back('success');
}

export const authEndpoints = [
  ['GET','/api/auth/status','查看本站登录状态和授权过期时间'],
  ['GET','/api/auth/google/login','跳转到 Google 授权'],
  ['GET',callbackPath,'接收 Google 授权回调'],
  ['POST','/api/auth/token','生成或轮换 10 分钟只读 API 令牌'],
  ['POST','/api/auth/revoke','注销当前 API 令牌'],
  ['POST','/api/auth/logout','退出本站并注销当前 API 令牌']
] as const;

export async function auth(req: Request, env: Bindings) {
  const url = new URL(req.url);
  const route = authEndpoints.find(e=>e[1]===url.pathname);
  if (!route) throw new Failure(404,'NOT_FOUND','授权接口不存在。');
  if (req.method!==route[0]) throw new Failure(405,'METHOD_NOT_ALLOWED','该授权接口仅允许 '+route[0]+'。');
  if (url.origin!==env.AUTH_ORIGIN) throw new Failure(403,'ORIGIN_REQUIRED','请使用站点配置的登录域名。');
  if (route[1]===callbackPath) return callback(req,env);
  if (route[1]==='/api/auth/google/login') return login(req,env);
  if (req.method==='POST' && (req.headers.get('Origin')!==env.AUTH_ORIGIN || !sameSite(req,env) ||
    !req.headers.get('Content-Type')?.startsWith('application/json'))) {
    throw new Failure(403,'ORIGIN_REQUIRED','请从本站发起授权操作。');
  }
  const current = await browser(req,env);
  if (route[1]==='/api/auth/status') {
    return success({configured: enabled(env), authenticated: !!current, scope, callback_url: env.AUTH_ORIGIN+callbackPath,
      expires_at: current ? new Date(current.expires).toISOString() : null});
  }
  if (route[1]==='/api/auth/logout') {
    if (current) await current.stub.close();
    const out = success({authenticated:false});
    out.headers.append('Set-Cookie',setCookie(browserCookie,'',0));
    out.headers.append('Set-Cookie',setCookie(flowCookie,'',0));
    return out;
  }
  if (!current) throw new Failure(401,'SESSION_EXPIRED','请先登录 Google。');
  if (route[1]==='/api/auth/revoke') {
    await current.stub.revoke();
    return success({revoked:true});
  }
  const secret = random();
  const expires = Math.min(Date.now()+600000,current.expires);
  const ok = await current.stub.issue(await seal(current.id,secret,'api',expires,current.token));
  if (!ok) throw new Failure(401,'SESSION_EXPIRED','请重新登录。');
  return success({token:'ytm_v1.'+current.id+'.'+secret,token_type:'Bearer',expires_at:new Date(expires).toISOString()});
}
