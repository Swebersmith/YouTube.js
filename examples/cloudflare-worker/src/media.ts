import { z } from 'zod';
import { Constants, FormatUtils, type Context, loadPlayer, type Misc, Utils, YTMusic } from './youtube';
import { Failure } from './http';

export const trackId = z.string().regex(/^[\w-]{11}$/);
export const audioTrack = z.strictObject({id: trackId, client: z.enum(['web','android']).optional()});
export const selection = audioTrack.extend({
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
  if (playback && input.client !== 'android') {
    try { await loadPlayer(ctx); } catch (error) { playerError = error; }
  }
  if (input.client === 'android' && ctx.admin) {
    throw new Failure(400, 'CLIENT_CONFLICT', '账号模式使用网页音乐客户端。');
  }
  // Music.getInfo hardcodes WEB_REMIX. Use the SDK's Music Android
  // client for anonymous audio requests when explicitly selected.
  async function fetchInfo() {
    if (input.client !== 'android') return ctx.music.getInfo(input.id);
    const response = await ctx.session.actions.execute('/player', {
      client: 'YTMUSIC_ANDROID', videoId: input.id, isAudioOnly: true
    });
    return new YTMusic.TrackInfo([response], ctx.session.actions, Utils.generateRandomString(16));
  }
  let info = await fetchInfo();
  if (info.playability_status?.status === 'UNPLAYABLE' && /reload|重新加载/i.test(info.playability_status.reason)) {
    info = await fetchInfo();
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
    const { client, ...options } = input;
    selected = FormatUtils.chooseFormat({ format: 'any', ...options, type: 'audio' },
      { ...data, formats: [], adaptive_formats: tracks.filter(f => hasAddress(f) && !f.drm_families?.length) });
  } catch {
    throw new Failure(422, 'NO_FORMAT', '没有匹配的独立音轨，请通过 formats 查看可用格式。', {
      itags: tracks.filter(f => hasAddress(f) && !f.drm_families?.length).map(f => f.itag),
      sabr: !!data.server_abr_streaming_url,
      hls: data.hls_manifest_url, dash: data.dash_manifest_url
    });
  }
  if (playerError && needsPlayer(selected)) throw playerError;
  if (!ctx.session.player && needsPlayer(selected)) await loadPlayer(ctx);
  const raw = await selected.decipher(ctx.session.player);
  if (!raw) throw new Failure(502, 'NO_URL', '该轨道没有独立的媒体地址。');
  const url = mediaURL(raw);
  if (url.searchParams.get('n')?.startsWith('enhanced_except_')) {
    throw new Failure(502, 'BAD_SIGNATURE', '播放器签名解析失败。');
  }
  url.searchParams.set('cpn', info.cpn);
  if (ctx.session.po_token && !url.searchParams.has('pot')) url.searchParams.set('pot', ctx.session.po_token);
  const query = new URLSearchParams({ id: input.id, itag: String(selected.itag) });
  if (input.client) query.set('client', input.client);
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
  for (const [k, v] of Object.entries(input)) if (v !== undefined) key.searchParams.set(k, String(v));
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
    exact.searchParams.sort();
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

// YouTube.js uses a bounded "range" query for audio. Translate it back to an
// HTTP range for the browser and validate the byte count before forwarding.
const blockSize = 1024 * 1024;
function byteRange(header: string | null, length: number) {
  const [from, to] = header?.slice(6).split('-') ?? ['0', ''];
  const start = from ? Number(from) : Math.max(0, length - Number(to));
  const end = from && to ? Math.min(Number(to), length - 1) : length - 1;
  if (start > end) return null;
  return { start, end };
}

export async function stream(ctx: Context, input: Selection, download = false) {
  const range = ctx.req.headers.get('Range');
  if (range !== null && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) {
    throw new Failure(416, 'INVALID_RANGE', '仅支持单个字节范围。');
  }
  const selected = await select(ctx, input);
  const { format } = selected;
  let source = mediaURL(selected.url);
  const length = Number(format.content_length);
  const knownSize = Number.isSafeInteger(length) && length > 0;
  const bytes = knownSize ? byteRange(range, length) : null;
  if (knownSize && !bytes) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + length } });
  const head = ctx.req.method === 'HEAD';
  const signal = ctx.req.signal;
  let refreshed = false;

  async function getBlock(start?: number, end?: number) {
    let target = new URL(source);
    const headers = new Headers(Constants.STREAM_HEADERS);
    if (start === undefined && range) headers.set('Range', range);
    for (let hop = 0; hop < 4; hop++) {
      if (start !== undefined) target.searchParams.set('range', start + '-' + end);
      const response = await fetch(target, {
        method: head ? 'HEAD' : 'GET', redirect: 'manual', headers, signal
      });
      if (!ctx.admin && !refreshed && (response.status === 403 || response.status === 410)) {
        await response.body?.cancel();
        refreshed = true;
        const fresh = await select(ctx, { id: input.id, itag: format.itag, client: input.client }, true);
        if (knownSize && Number(fresh.format.content_length) !== length) {
          throw new Failure(502, 'MEDIA_CHANGED', '音轨已更新，请重新播放。');
        }
        source = mediaURL(fresh.url);
        target = new URL(source);
        continue;
      }
      if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
        await response.body?.cancel();
        target = mediaURL(new URL(response.headers.get('location')!, target).href);
        continue;
      }
      if (response.status === 416) {
        await response.body?.cancel();
        return response;
      }
      const type = response.headers.get('content-type') || format.mime_type;
      if (![200,206].includes(response.status) || !/^(audio\/|application\/octet-stream)/i.test(type)) {
        await response.body?.cancel();
        throw new Failure(502, 'MEDIA_FAILED', '媒体服务器未返回可播放的数据。', { status: response.status });
      }
      if (start !== undefined && end !== undefined) {
        const size = response.headers.get('content-length');
        const part = response.headers.get('content-range');
        if ((size && Number(size) !== end - start + 1) || (part && part !== `bytes ${start}-${end}/${length}`)) {
          await response.body?.cancel();
          throw new Failure(502, 'MEDIA_RANGE', '上游返回的音频范围不匹配。');
        }
      }
      return response;
    }
    throw new Failure(502, 'TOO_MANY_REDIRECTS', '媒体服务器重定向次数过多。');
  }

  const out = new Headers({ 'Content-Type': format.mime_type, 'Accept-Ranges': 'bytes' });
  if (download) {
    const ext = format.mime_type.startsWith('audio/mp4') ? 'm4a' : 'webm';
    out.set('Content-Disposition', 'attachment; filename="' + input.id + '.' + ext + '"');
  }
  if (!bytes) {
    const response = await getBlock();
    for (const name of ['content-range','content-length','accept-ranges','last-modified','etag']) {
      const value = response.headers.get(name);
      if (value) out.set(name, value);
    }
    return new Response(response.status === 416 ? null : response.body, { status: response.status, headers: out });
  }
  const { start, end } = bytes;
  const size = end - start + 1;
  const status = range ? 206 : 200;
  out.set('Content-Length', String(size));
  if (range) out.set('Content-Range', `bytes ${start}-${end}/${length}`);
  if (head) return new Response(null, { status, headers: out });

  let last = Math.min(start + blockSize - 1, end);
  const first = await getBlock(start, last);
  if (first.status === 416) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + length } });
  if (last === end) return new Response(first.body, { status, headers: out });

  // Backpressure follows the player. Never buffer the whole track in Worker memory.
  const pipe = new FixedLengthStream(size);
  async function relay() {
    let block = first;
    try {
      while (block.body && block.status !== 416) {
        await block.body.pipeTo(pipe.writable, { preventClose: true, signal });
        if (last === end) return await pipe.writable.close();
        const next = last + 1;
        last = Math.min(next + blockSize - 1, end);
        block = await getBlock(next, last);
      }
      throw new Error('Incomplete audio');
    } catch (error) {
      await pipe.writable.abort(error).catch(() => {});
    }
  }
  void relay();
  return new Response(pipe.readable, { status, headers: out });
}
