import variant from '@jitl/quickjs-wasmfile-release-sync';
import wasmModule from '../node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm';
import { newQuickJSWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core';
import { Clients, ClientType, Constants, Session, Log, Platform, Player, type Types } from 'youtubei.js/cf-worker';
import { Failure, readBody } from './http';

export * from 'youtubei.js/cf-worker';

// Never evaluate upstream JavaScript in the Worker global or expose host functions.
Log.setLevel(Log.Level.NONE);
// youtubei.js 18.3.0 still advertises Music 5.34.51, retired by the player API.
// Version published by Google Play for com.google.android.apps.youtube.music.
Object.assign(Constants.CLIENTS.YTMUSIC_ANDROID, { VERSION: '9.38.51' });
Platform.shim.eval = async ({ output }) => {
  const vm = await newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmModule }));
  // Workers' wall clock can be fixed during CPU work. Bound instruction polls, too.
  let polls = 0;
  const result = vm.evalCode('(function(){\n' + output + '\n})()', {
    memoryLimitBytes: 12 * 1024 * 1024,
    maxStackSizeBytes: 512 * 1024,
    shouldInterrupt: () => ++polls > 1000
  });
  if (!result || typeof result !== 'object') throw new Failure(502, 'BAD_SIGNATURE', '播放器签名解析失败。');
  return result;
};

export interface Context {
  admin: boolean;
  music: Clients.Music;
  session: Session;
  req: Request;
}

// Cache only the public, extracted player program. Each call gets a new session.
function playerCache(req: Request): Types.ICache {
  const cache = caches.default;
  const url = (id: string) => new URL('/_player/v1/' + encodeURIComponent(id), req.url).href;
  return {
    cache_dir: '',
    async get(id) {
      try { return await (await cache.match(url(id)))?.arrayBuffer(); } catch { return undefined; }
    },
    async set(id, data) {
      const response = new Response(data, { headers: { 'Cache-Control': 'public, max-age=86400' } });
      await cache.put(url(id), response).catch(() => {});
    },
    async remove(id) {
      await cache.delete(url(id)).catch(() => {});
    }
  };
}

export async function loadPlayer(ctx: Context) {
  const session = ctx.session;
  if (session.player) return;
  try {
    session.player = await Player.create(playerCache(ctx.req), session.http.fetch_function, session.po_token);
  } catch {
    throw new Failure(502, 'PLAYER_FAILED', '无法获取或解析 YouTube 播放器。');
  }
}

// The SDK reads JSON and scripts in memory. Cap these responses and fail closed on redirects.
const youtubeFetch: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.protocol !== 'https:' || url.port || !['www.youtube.com', 'music.youtube.com'].includes(url.hostname)) {
    throw new Failure(502, 'UNEXPECTED_HOST', '上游主机不在允许列表内。');
  }
  const res = await fetch(input, { ...init, redirect: 'manual', signal: AbortSignal.timeout(20_000) })
    .catch(error => {
      if (error instanceof Error && error.name === 'TimeoutError') throw error;
      throw new Failure(502, 'YOUTUBE_NETWORK', '无法连接 YouTube Music，请检查部署节点的网络。');
    });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Failure(res.status === 429 ? 429 : 502, 'YOUTUBE_HTTP', 'YouTube 拒绝了请求。', { status: res.status });
  }
  if (res.status === 204) return new Response(null, { status: 204 });
  const text = await readBody(res.body, 8 * 1024 * 1024, true);
  return new Response(text, { headers: { 'content-type': res.headers.get('content-type') ?? 'application/json' } });
};

export async function session(req: Request, env: Bindings, admin: boolean, playback = false): Promise<Context> {
  const session = await Session.create({
    client_type: ClientType.MUSIC,
    // Keep the same desktop User-Agent for subsequent pages (Swebersmith/YouTube.js @ 0868d70).
    user_agent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36',
    fetch: youtubeFetch, lang: env.DEFAULT_LANG, location: env.DEFAULT_REGION,
    retrieve_player: false, generate_session_locally: admin || !playback, retrieve_innertube_config: false,
    enable_session_cache: false, cookie: admin ? env.YOUTUBE_COOKIE || undefined : undefined,
    visitor_data: admin ? env.YT_VISITOR_DATA || undefined : undefined,
    po_token: admin ? env.YT_PO_TOKEN || undefined : undefined
  });
  return { music: new Clients.Music(session), session, req, admin };
}
