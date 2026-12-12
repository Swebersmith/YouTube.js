import { googleCredential, isSessionKey } from './auth';
import { Failure } from './failure';
export { Failure } from './failure';

export type Access = 'read' | 'account' | 'history';

async function matches(input: string, expected?: string) {
  if (!expected || !input) return false;
  const hash = (value: string) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  const [a, b] = await Promise.all([hash(input), hash(expected)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

export async function authorize(req: Request, env: Bindings, access: Access, skipSession = false) {
  const key = req.headers.get('Authorization')?.match(/^Bearer (\S+)$/i)?.[1] ?? '';
  const admin = await matches(key, env.ADMIN_KEY);
  if (admin && await matches(key, env.API_KEY)) {
    throw new Failure(503, 'KEY_CONFLICT', '请为管理员和只读访问配置不同的密钥。');
  }
  const siteKey = isSessionKey(key) ? req.headers.get('X-API-Key') ?? '' : key;
  if (!admin && (env.API_KEY || siteKey) && !await matches(siteKey, env.API_KEY)) {
    throw new Failure(401, 'UNAUTHORIZED', '请提供有效的 Bearer 密钥。');
  }
  const google = admin || (skipSession && !isSessionKey(key)) ? undefined : await googleCredential(req,env,key);
  if (access === 'account' && !admin && !google) throw new Failure(403,'ACCOUNT_REQUIRED','请先授权 Google 账号。');
  if (access === 'history' && !admin) throw new Failure(403, 'ADMIN_REQUIRED', '历史写入需要管理员密钥。');
  if (access === 'history' && env.ENABLE_HISTORY !== 'true') {
    throw new Failure(403, 'HISTORY_DISABLED', '管理员尚未启用音乐播放历史写入。');
  }
  if (access !== 'read' && !google && !env.YOUTUBE_COOKIE) {
    throw new Failure(503, 'LOGIN_REQUIRED', '请先在 Worker 机密中配置 YouTube 登录信息。');
  }
  return {admin, google};
}

export async function readBody(body: ReadableStream<Uint8Array> | null, max: number, upstream = false) {
  if (!body) return '';
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let output = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return output + decoder.decode();
    if ((size += value.byteLength) > max) {
      await reader.cancel();
      throw new Failure(upstream ? 502 : 413, 'TOO_LARGE', '数据超过大小限制。');
    }
    output += decoder.decode(value, { stream: true });
  }
}

export async function parameters(req: Request, url: URL) {
  if (req.method !== 'POST') {
    const args: Record<string, unknown> = Object.create(null);
    for (const [key, value] of url.searchParams) {
      if (Object.hasOwn(args, key)) throw new Failure(400, 'DUPLICATE_PARAMETER', '参数重复。');
      args[key] = value;
    }
    return args;
  }
  if (!req.headers.get('Content-Type')?.match(/^application\/json(?:;|$)/i)) {
    throw new Failure(415, 'JSON_REQUIRED', '请求体格式须为 application/json。');
  }
  const data = await readBody(req.body, 65536);
  try {
    return JSON.parse(data);
  } catch {
    throw new Failure(400, 'INVALID_JSON', '无法解析 JSON。');
  }
}

export function respond(req: Request, env: Bindings, response: Response) {
  const out = new Response(response.body, response);
  if (!out.headers.has('Cache-Control')) out.headers.set('Cache-Control', 'private, no-store');
  out.headers.set('X-Content-Type-Options', 'nosniff');
  out.headers.set('Referrer-Policy', 'no-referrer');
  out.headers.set('Vary', 'Origin');
  const origin = req.headers.get('Origin');
  const allowed = env.CORS_ORIGINS.split(',').map(x => x.trim());
  if (!new URL(req.url).pathname.startsWith('/api/auth/') && origin && (allowed.includes('*') || allowed.includes(origin))) {
    out.headers.set('Access-Control-Allow-Origin', origin);
    out.headers.set('Access-Control-Allow-Methods', 'GET, POST, HEAD, OPTIONS');
    out.headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, Range');
    out.headers.set('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
    out.headers.set('Access-Control-Max-Age', '600');
  }
  return out;
}
