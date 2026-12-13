import {receiveAudio} from './sabr';
import { z } from 'zod';
import { Constants, FormatUtils, type Context, loadPlayer, type Misc, Utils, YTMusic } from './youtube';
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
  // Only the Music player response is needed here. Music.getInfo would
  // also download and parse an entire queue on each playback request.
  async function fetchInfo() {
    const response = await ctx.session.actions.execute('/player', {
      client: 'YTMUSIC', videoId: input.id,
      playbackContext: { contentPlaybackContext: {
        vis: 0, splay: false, lactMilliseconds: '-1', signatureTimestamp: ctx.session.player?.signature_timestamp
      } },
      ...(ctx.session.po_token && { serviceIntegrityDimensions: { poToken: ctx.session.po_token } })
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

type Media = Awaited<ReturnType<typeof getMedia>>;
async function resolveTrack(ctx: Context, input: Selection, media?: Media) {
  const { info, data, tracks, playerError } = media ?? await getMedia(ctx, input, true);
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
  const { info, data, tracks } = await getMedia(ctx, input, true);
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
  if (ctx.privateSession) return resolveTrack(ctx, input);
  const cache = await caches.open('music-public-tracks');
  const key = new URL('/_audio/v1', ctx.req.url);
  for (const [k, v] of Object.entries(input)) key.searchParams.set(k, String(v));
  key.searchParams.sort();
  if (!refresh) {
    const hit = await cache.match(key.href).catch(() => undefined);
    if (hit) return hit.json<Awaited<ReturnType<typeof resolveTrack>>>();
  }
  const result = await resolveTrack(ctx, input);
  const ttl = Math.min(900, Math.floor((result.expires.getTime() - Date.now()) / 1000) - 60);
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

// Some media hosts implement HTTP byte ranges instead of the SDK's query syntax.
// Only accept an exact 206 range from the same signed URL, never a whole file
// presented as a suffix. Keep redirects inside the caller's host validation.
async function fetchPart(target: URL, init: RequestInit, start:number, end:number, size:number) {
  const part = new URL(target);
  part.searchParams.set('range', start + '-' + end);
  const response = await fetch(part, init);
  if (![400,403,416].includes(response.status)) return response;
  const headers = new Headers(init.headers);
  headers.set('Range', 'bytes=' + start + '-' + end);
  const status = response.status;
  await response.body?.cancel();
  const standard = await fetch(target, {...init,headers});
  if ((standard.status === 206 && standard.headers.get('content-range') === `bytes ${start}-${end}/${size}`) ||
     (standard.status >= 300 && standard.status < 400 && standard.headers.has('location'))) return standard;
  await standard.body?.cancel();
  return new Response(null,{status});
}

// Probe only a small suffix of the chosen public audio track, without sending
// cookies, authorization headers or URL data to a third party.
async function checkEnd(ctx: Context, result: Awaited<ReturnType<typeof resolveTrack>>) {
  const size = result.format.content_length;
  if (!size) return null;
  let target = mediaURL(result.url);
  const count = Math.min(size,1024);
  const signal = AbortSignal.any([AbortSignal.timeout(8000), ctx.req.signal]);
  const headers = new Headers(Constants.STREAM_HEADERS);
  let res: Response | undefined;
  for (let hop = 0; hop < 4; hop++) {
    res = await fetchPart(target, { method: 'GET', headers, redirect: 'manual', signal }, size-count, size-1, size);
    if (res.status < 300 || res.status >= 400 || !res.headers.has('location')) break;
    await res.body?.cancel();
    target = mediaURL(new URL(res.headers.get('location')!, target).href);
  }
  if (!res) return null;
  const type = res.headers.get('content-type') || result.format.mime_type;
  if (!res.ok || !res.body || !/^(audio\/|application\/octet-stream)/i.test(type)) {
    await res.body?.cancel();
    return false;
  }
  const reader = res.body.getReader();
  let total = 0;
  try {
    while (total <= count) {
      const {done,value} = await reader.read();
      if (done) break;
      total += value.byteLength;
    }
    return total === count;
  } finally { await reader.cancel(); }
}

export async function play(ctx: Context, { check, ...input }: Selection & { check?: boolean }) {
  const result = await select(ctx, input);
  const { url, signature_cipher, cipher, ...format } = result.format;
  // Pin a public fallback to the same access mode for all range requests.
  // Do not mutate the version in the shared metadata cache.
  const selected = ctx.publicFallback
    ? { ...result, format, public_fallback: true, stream_url: result.stream_url + '&public=true' }
    : { ...result, format };
  if (!check) return selected;
  const end_accessible = await checkEnd(ctx, result).catch(() => null);
  return { ...selected, end_accessible, whole_url: selected.stream_url + '&whole=true', preview_url: selected.stream_url + '&preview=true' };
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

// A failed seek does not prove sequential access is unavailable. Let clients
// fetch one complete response and verify its byte count before playback.
async function wholeTrack(ctx:Context, input:Selection) {
  const media=await getMedia(ctx,input,true);
  const selected=await resolveTrack(ctx,input,media);
  const size=Number(selected.format.content_length);
  if (!Number.isSafeInteger(size) || size<=0 || size>16*1024*1024) {
    throw new Failure(422,'SIZE_UNSUPPORTED','请使用分段播放。');
  }
  const headers = new Headers(Constants.STREAM_HEADERS);
  const signal = ctx.req.signal;
  const attempts: {mode:string;status:number;length:number|null}[] = [];
  for (const mode of ['get','range']) {
    let target=mediaURL(selected.url);
    for (let hop=0;hop<4;hop++) {
      if (mode==='range') target.searchParams.set('range','0-'+(size-1));
      const response=await fetch(target,{headers,signal,redirect:'manual'});
      const location=response.headers.get('location');
      if (response.status>=300 && response.status<400 && location) {
        await response.body?.cancel();
        target=mediaURL(new URL(location,target).href);
        continue;
      }
      const type=response.headers.get('content-type') || '';
      const length=response.headers.get('content-length');
      const part=response.headers.get('content-range');
      if (response.body && (response.status===200 || response.status===206)
        && /^(audio\/|application\/octet-stream)/i.test(type)
        && (length===null || Number(length)===size) && (part===null ? response.status===200 : part===`bytes 0-${size-1}/${size}`)) {
        let body=response.body;
        if (length===null) {
          const pipe=new FixedLengthStream(size);
          void body.pipeTo(pipe.writable,{signal}).catch(()=>{});
          body=pipe.readable;
        }
        return new Response(body,{headers:{'Content-Type':selected.format.mime_type,
          'Content-Length':String(size),'Accept-Ranges':'none','X-Audio-Mode':mode}});
      }
      attempts.push({mode,status:response.status,length:length===null?null:Number(length)});
      await response.body?.cancel();
      if (response.status===429) throw new Failure(429,'RATE_LIMITED','媒体服务限流，请稍后重试。');
      break;
    }
  }
  // SABR is negotiated in a fresh /player response, never persisted in the
  // anonymous URL cache. A denial here must not be converted into a preview.
  const {info,data,tracks}=media;
  const config=info.player_config?.media_common_config?.media_ustreamer_request_config?.video_playback_ustreamer_config;
  const format=tracks.find(f=>f.itag===selected.format.itag && !f.drm_families?.length);
  if (format && config && data.server_abr_streaming_url && !info.basic_info.is_live && ctx.session.player) {
    const url=await ctx.session.player.decipher(data.server_abr_streaming_url);
    return receiveAudio(ctx,{id:selected.id,url,config,format},mediaURL);
  }
  throw new Failure(502,'FULL_TRACK_UNAVAILABLE','媒体服务器未提供完整音轨。',{size,attempts});
}

export async function stream(ctx: Context, input: Selection, download = false, preview = false, whole = false) {
  const range = ctx.req.headers.get('Range');
  if (range !== null && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) {
    throw new Failure(416, 'INVALID_RANGE', '仅支持单个字节范围。');
  }
  if (whole && (preview || range || ctx.req.method==='HEAD')) {
    throw new Failure(400,'CONFLICTING_MODE','整轨读取不支持试听、HEAD 或 Range。');
  }
  if (whole) return wholeTrack(ctx,input);
  const selected = await select(ctx, input);
  const { format } = selected;
  let source = mediaURL(selected.url);
  const sourceLength = Number(format.content_length);
  // Serve a bounded beginning for the player's clearly labelled 30 s preview.
  // The extra few seconds cover container headers and variable audio bitrate.
  const length = preview ? Math.min(sourceLength, Math.ceil((format.average_bitrate || format.bitrate) * 36 / 8), blockSize) : sourceLength;
  const knownSize = Number.isSafeInteger(length) && length > 0;
  if (preview && !knownSize) throw new Failure(422, 'NO_PREVIEW', '没有可供试听的音轨。');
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
      const init: RequestInit = { method: head ? 'HEAD' : 'GET', redirect: 'manual', headers, signal };
      const response = start !== undefined && end !== undefined
        ? await fetchPart(target, init, start, end, sourceLength)
        : await fetch(target, init);
      if (!ctx.privateSession && !refreshed && (response.status === 403 || response.status === 410)) {
        await response.body?.cancel();
        refreshed = true;
        const fresh = await select(ctx, { id: input.id, itag: format.itag }, true);
        if (knownSize && Number(fresh.format.content_length) !== sourceLength) {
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
        if ((size && Number(size) !== end - start + 1) || (part && part !== `bytes ${start}-${end}/${sourceLength}`)) {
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
