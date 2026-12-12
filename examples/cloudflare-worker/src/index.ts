import { z } from 'zod';
import { auth, authEndpoints } from './auth';
export { MusicSession } from './auth';
import { authorize, Failure, parameters, respond } from './http';
import { operations } from './operations';
import { json, serialize } from './results';
import { session } from './youtube';
import { catalog, openapi } from './docs';

async function handle(req: Request, env: Bindings) {
  const url = new URL(req.url);
  const path = url.pathname;
  if (req.method === 'OPTIONS') return new Response(null, { status: 204 });
  if (path.startsWith('/api/auth/')) return auth(req, env);
  if (req.method === 'GET') {
    if (path === '/') return json({ name: 'YouTube Music API', endpoints: '/api/music', openapi: '/openapi.json', health: '/health' });
    if (path === '/health') return json({ ok: true, version: '1.0.0', operations: operations.size, auth_operations: authEndpoints.length });
    if (path === '/api/auth') return json({ok:true,data:authEndpoints.map(([method,path,summary])=>({method,path,summary}))});
    if (path === '/api/music') return json({ ok: true, data: catalog() });
    if (path === '/openapi.json') return json(openapi(!!env.API_KEY));
  }
  const name = path.startsWith('/api/music/') ? path.slice('/api/music/'.length) : '';
  const op = operations.get(name);
  if (!op) throw new Failure(404, 'NOT_FOUND', '接口不存在，请查阅 /api/music。');
  if (!op.methods.includes(req.method)) {
    throw new Failure(405, 'METHOD_NOT_ALLOWED', '该接口支持 ' + op.methods.join('、') + '。');
  }
  const browser = !req.headers.has('Authorization') && !req.headers.has('X-Google-Access-Token');
  const publicStream = browser && name === 'stream' && req.method !== 'POST' && url.searchParams.get('public') === 'true';
  const {admin, google} = await authorize(req, env, op.access, name === 'cover' || publicStream);
  const input = await parameters(req, url);
  const playback = ['stream','download','play','formats','dash'].includes(name);
  const anonymousPost = browser && name === 'stream' && req.method === 'POST' && (input?.public === true || input?.public === 'true');
  const ctx = await session(req, env, admin, playback, anonymousPost ? undefined : google);
  let result: unknown;
  let fallback = false;
  try {
    result = await op.run(ctx, input);
  } catch (error) {
    // A web login is optional for public tracks. Never retry an explicit API
    // credential, personal data, a denied track or a write as an anonymous user.
    if (!browser || !google || !['play','stream','formats'].includes(name) ||
      !(error instanceof Failure) || error.code !== 'GOOGLE_GRANT_REJECTED') throw error;
    const anonymous = await session(req,env,false,true);
    anonymous.publicFallback = true;
    fallback = true;
    result = await op.run(anonymous,input);
  }
  const response = result instanceof Response ? result : json({ok:true,data:serialize(result)});
  if (fallback) response.headers.set('X-Music-Access','public-fallback');
  return response;
}

function failure(e: unknown) {
  if (e instanceof Failure) return e;
  if (e instanceof z.ZodError) return new Failure(400, 'INVALID_PARAMETERS', '请检查请求参数。', e.issues.map(i => ({
    path: i.path, code: i.code, message: i.message
  })));
  if (e instanceof Error) {
    if (e.name === 'TimeoutError') return new Failure(504, 'TIMEOUT', '上游请求超时。');
    if (e.message.includes('must be signed in')) return new Failure(403, 'LOGIN_REQUIRED', '该操作需要登录。');
    if (e.message.includes('video is unavailable')) return new Failure(404, 'VIDEO_UNAVAILABLE', '曲目不可用。');
    if (/filter|sort option/i.test(e.message)) return new Failure(400, 'INVALID_FILTER', '所选筛选或排序条件不可用。');
  }
  return new Failure(502, 'UPSTREAM_FAILED', '请求 YouTube 或解析响应失败。');
}

export default {
  async fetch(req, env) {
    try {
      return respond(req, env, await handle(req, env));
    } catch (e) {
      const { code, status, message, details } = failure(e);
      if (status >= 500) console.error({ code, status, errorType: e instanceof Error ? e.name : 'unknown' });
      const response = json({ ok: false, error: { code, message, details } }, status);
      if (status === 401) response.headers.set('WWW-Authenticate', 'Bearer');
      return respond(req, env, response);
    }
  }
} satisfies ExportedHandler<Bindings>;
