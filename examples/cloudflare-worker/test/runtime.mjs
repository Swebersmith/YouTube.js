import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { readdirSync } from 'node:fs';

export function runtime(outboundService, bindings = {}) {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modulesRoot: 'dist',
    modules: [
      { type: 'ESModule', path: 'dist/index.js' },
      ...readdirSync('dist').filter(f => /\.wasm$/.test(f)).map(f =>
        ({ type: 'CompiledWasm', path: 'dist/' + f }))
    ],
    compatibilityDate: '2026-12-08',
    durableObjects: { AUTH_SESSIONS: { className: "MusicSession", useSQLite: true } },
    outboundService,
    bindings: { AUTH_ORIGIN: 'https://worker.example', DEFAULT_LANG: 'zh-CN', DEFAULT_REGION: 'US', CORS_ORIGINS: '', ENABLE_HISTORY: 'false', ...bindings }
  }));
  return {
    fetch: (path, init) => mf.dispatchFetch('https://worker.example' + path, {redirect:'manual', ...init}),
    ready: () => mf.ready,
    close: () => mf.dispose()
  };
}
