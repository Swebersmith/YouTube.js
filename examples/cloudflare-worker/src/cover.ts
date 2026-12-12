import { z } from 'zod';
import { Failure } from './http';

const hosts = new Set(['yt3.googleusercontent.com', 'lh3.googleusercontent.com', 'lh4.googleusercontent.com',
  'i.ytimg.com', 'i1.ytimg.com', 'i2.ytimg.com', 'i3.ytimg.com', 'i4.ytimg.com', 'yt3.ggpht.com']);

export const coverInput = z.strictObject({ url: z.url().max(2048) });

export async function cover(input: z.infer<typeof coverInput>) {
  const url = new URL(input.url);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !hosts.has(url.hostname)) {
    throw new Failure(400, 'INVALID_COVER', '仅接受音乐搜索结果中的封面地址。');
  }
  const image = await fetch(url, {
    headers: { Accept: 'image/webp,image/jpeg,image/png' }, redirect: 'manual',
    signal: AbortSignal.timeout(10000), cf: { cacheEverything: true, cacheTtlByStatus: { '200': 86400 } }
  });
  const mime = image.headers.get('content-type')?.split(';')[0];
  if (!image.ok || !mime || !/^image\/(?:jpeg|png|webp|avif)$/.test(mime)) {
    await image.body?.cancel();
    throw new Failure(502, 'COVER_FAILED', '获取封面失败。');
  }
  return new Response(image.body, { headers: { 'Content-Type': mime, 'Cache-Control': 'public, max-age=86400' } });
}
