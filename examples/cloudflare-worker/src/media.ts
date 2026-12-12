import { z } from 'zod';
import { Constants, FormatUtils, type Context, loadPlayer, type Misc, type YTMusic } from './youtube';
import { Failure } from './http';

export const trackId = z.string().regex(/^[\w-]{11}$/);
export const selection = z.strictObject({
  id: trackId,
  itag: z.coerce.number().int().positive().optional(),
  quality: z.enum(['best', 'bestefficiency']).optional(),
  format: z.enum(['mp4', 'webm', 'any']).optional(),
  codec: z.string().max(48).optional(),
  language: z.string().max(24).optional()
});
type Selection = z.infer<typeof selection>;

function isAudio(f: Misc.Format) {
  return f.has_audio && !f.has_video && f.mime_type.startsWith('audio/');
}

function checkStatus(info: YTMusic.TrackInfo) {
  const status = info.playability_status?.status;
  if (status && status !== 'OK') {
    throw new Failure(422, 'NOT_PLAYABLE', 'YouTube 未授权本次播放。', { status, reason: info.playability_status?.reason });
  }
  if (!info.streaming_data) throw new Failure(422, 'NO_STREAM', '没有可用的流。');
  return info.streaming_data;
}

async function getMedia(ctx: Context, input: Selection, playback = false) {
  // WEB_REMIX may need the player's signature timestamp in the initial request.
  // Direct, unsigned audio remains usable if the script is unavailable.
  let playerError: unknown;
  if (playback) {
    try { await loadPlayer(ctx); } catch (error) { playerError = error; }
  }
  let info = await ctx.music.getInfo(input.id);
  if (info.playability_status?.status === 'UNPLAYABLE' && /reload|重新加载/i.test(info.playability_status.reason)) {
    info = await ctx.music.getInfo(input.id);
  }
  const data = checkStatus(info);
  const tracks = data.adaptive_formats.filter(isAudio);
  return { info, data, tracks, playerError };
}

function hasAddress(f: Misc.Format) {
  return !!(f.url || f.cipher || f.signature_cipher);
}

function needsPlayer(f: Misc.Format) {
  return f.cipher || f.signature_cipher || (f.url && new URL(f.url).searchParams.has('n'));
}

function mediaURL(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !url.hostname.endsWith('.googlevideo.com')) {
    throw new Failure(502, 'INVALID_MEDIA_HOST', '上游未返回有效的媒体主机。');
  }
  return url;
}

async function resolveTrack(ctx: Context, input: Selection) {
  const { info, data, tracks, playerError } = await getMedia(ctx, input, true);
  let selected: Misc.Format;
  try {
    selected = FormatUtils.chooseFormat({ format: 'any', ...input, type: 'audio' },
      { ...data, formats: [], adaptive_formats: tracks.filter(f => hasAddress(f) && !f.drm_families?.length) });
  } catch {
    throw new Failure(422, 'NO_FORMAT', '没有匹配的独立音轨，请通过 formats 查看可用格式。', {
      itags: tracks.filter(f => hasAddress(f) && !f.drm_families?.length).map(f => f.itag),
      sabr: !!data.server_abr_streaming_url,
      hls: data.hls_manifest_url, dash: data.dash_manifest_url
    });
  }
  if (playerError && needsPlayer(selected)) throw playerError;
  const raw = await selected.decipher(ctx.session.player);
  if (!raw) throw new Failure(502, 'NO_URL', '该轨道没有独立的媒体地址。');
  const url = mediaURL(raw);
  if (url.searchParams.get('n')?.startsWith('enhanced_except_')) {
    throw new Failure(502, 'BAD_SIGNATURE', '播放器签名解析失败。');
  }
  url.searchParams.set('cpn', info.cpn);
  if (ctx.session.po_token && !url.searchParams.has('pot')) url.searchParams.set('pot', ctx.session.po_token);
  const query = new URLSearchParams({ id: input.id, itag: String(selected.itag) });
  return {
    id: input.id, music_url: 'https://music.youtube.com/watch?v=' + input.id, title: info.basic_info.title, expires: data.expires,
    format: selected, url: url.href, stream_url: '/api/music/stream?' + query,
    hls: data.hls_manifest_url, dash: data.dash_manifest_url
  };
}

export async function formats(ctx: Context, input: Selection) {
  const { info, data, tracks } = await getMedia(ctx, input);
  const describe = (track: Misc.Format) => {
    const { url, cipher, signature_cipher, ...details } = track;
    return { ...details, has_address: hasAddress(track) };
  };
  return {
    id: input.id, music_url: 'https://music.youtube.com/watch?v=' + input.id, title: info.basic_info.title, expires: data.expires,
    formats: tracks.map(describe), sabr: !!data.server_abr_streaming_url,
    hls: data.hls_manifest_url, dash: data.dash_manifest_url
  };
}

// Reuse short-lived anonymous metadata across range requests. Do not cache audio or account URLs.
async function select(ctx: Context, input: Selection, refresh = false) {
  if (ctx.admin) return resolveTrack(ctx, input);
  const cache = await caches.open('music-public-tracks');
  const key = new URL('/_audio/v1', ctx.req.url);
  for (const [k, v] of Object.entries(input)) key.searchParams.set(k, String(v));
  key.searchParams.sort();
  if (!refresh) {
    const hit = await cache.match(key.href).catch(() => undefined);
    if (hit) return hit.json<Awaited<ReturnType<typeof resolveTrack>>>();
  }
  const result = await resolveTrack(ctx, input);
  const ttl = Math.min(300, Math.floor((result.expires.getTime() - Date.now()) / 1000) - 60);
  if (ttl > 0) {
    const response = Response.json(result, { headers: { 'Cache-Control': 'public, max-age=' + ttl } });
    await cache.put(key.href, response).catch(() => {});
    const exact = new URL('/_audio/v1', ctx.req.url);
    exact.search = new URL(result.stream_url, ctx.req.url).search;
    if (key.href !== exact.href) {
      await cache.put(exact.href, Response.json(result, { headers: { 'Cache-Control': 'public, max-age=' + ttl } })).catch(() => {});
    }
  }
  return result;
}

export async function play(ctx: Context, input: Selection) {
  const result = await select(ctx, input);
  const { url, signature_cipher, cipher, ...format } = result.format;
  return { ...result, format };
}

export async function dash(ctx: Context, input: Selection) {
  const { info, data, tracks, playerError } = await getMedia(ctx, input, true);
  if (info.basic_info.is_live) {
    if (!data.dash_manifest_url) throw new Failure(422, 'NO_DASH', '请使用 formats 返回的直播清单。');
    return Response.redirect(mediaURL(data.dash_manifest_url).href);
  }
  if (playerError && tracks.some(needsPlayer)) throw playerError;
  if (!tracks.some(t => hasAddress(t) && !t.drm_families?.length && t.init_range && t.index_range)) {
    throw new Failure(422, 'NO_DASH', '没有可用于 DASH 的独立音轨。');
  }
  return new Response(await info.toDash({ format_filter: f => !isAudio(f) || !hasAddress(f) || !!f.drm_families?.length }), { headers: { 'Content-Type': 'application/dash+xml' } });
}

export async function stream(ctx: Context, input: Selection, download = false) {
  const range = ctx.req.headers.get('Range');
  if (range !== null && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) {
    throw new Failure(416, 'INVALID_RANGE', '仅支持单个字节范围。');
  }
  const { format, url } = await select(ctx, input);
  let target = mediaURL(url);
  let refreshed = false;
  const headers = new Headers(Constants.STREAM_HEADERS);
  if (range) headers.set('Range', range);
  // Resolve every hop again. Client headers and cookies never reach the CDN.
  for (let hop = 0; hop < 4; hop++) {
    const response = await fetch(target, {
      method: ctx.req.method === 'HEAD' ? 'HEAD' : 'GET',
      redirect: 'manual', headers, signal: ctx.req.signal
    });
    if (!ctx.admin && !refreshed && (response.status === 403 || response.status === 410)) {
      await response.body?.cancel();
      refreshed = true;
      target = mediaURL((await select(ctx, {id: input.id, itag: format.itag}, true)).url);
      continue;
    }
    if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
      await response.body?.cancel();
      target = mediaURL(new URL(response.headers.get('location')!, target).href);
      continue;
    }
    const out = new Headers();
    for (const name of ['content-range', 'accept-ranges', 'content-length', 'last-modified', 'etag']) {
      const value = response.headers.get(name);
      if (value) out.set(name, value);
    }
    if (response.status === 416) {
      await response.body?.cancel();
      return new Response(null, { status: 416, headers: out });
    }
    const type = response.headers.get('content-type') || format.mime_type;
    if (![200, 206].includes(response.status) || !/^audio\/|^application\/octet-stream/i.test(type)) {
      await response.body?.cancel();
      throw new Failure(502, 'MEDIA_FAILED', '媒体服务器未返回可播放的数据。', { status: response.status });
    }
    out.set('content-type', type);
    if (download) {
      const ext = format.mime_type.startsWith('audio/mp4') ? 'm4a' : 'webm';
      out.set('Content-Disposition', 'attachment; filename="' + input.id + '.' + ext + '"');
    }
    return new Response(response.body, { status: response.status, headers: out });
  }
  throw new Failure(502, 'TOO_MANY_REDIRECTS', '媒体服务器重定向次数过多。');
}
