import assert from 'node:assert/strict';

const base = new URL(process.argv[2] || 'http://127.0.0.1:8787');
const origin = base.origin;
if (base.protocol !== 'https:' && !['127.0.0.1','localhost','[::1]'].includes(base.hostname)) {
  throw new Error('请提供 HTTPS 地址。');
}
const headers = process.env.API_KEY ? { Authorization: 'Bearer ' + process.env.API_KEY } : {};
async function request(path, extraHeaders) {
  const target = new URL(path, origin);
  assert.equal(target.origin, origin);
  const response = await fetch(target, {
    redirect: 'error', signal: AbortSignal.timeout(60_000), headers: { ...headers, ...extraHeaders }
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error([target.pathname, response.status, body.error?.code, body.error?.message].filter(Boolean).join(' '));
  }
  return response;
}

async function run() {
  const health = await (await request('/health')).json();
  assert.ok(health.ok && health.operations);
  console.log('Worker 正常，共 ' + health.operations + ' 个音乐接口。');
  const query = encodeURIComponent(process.argv[3] || 'piano');
  const search = await (await request('/api/music/search?type=song&q=' + query)).json();
  const track = search.data.items.find(row => row.type === 'song' && /^[\w-]{11}$/.test(row.id));
  assert.ok(track, '没有找到可测试的歌曲，请更换关键词。');
  console.log('搜索成功，歌曲 ID 为 ' + track.id);
  const playback = await (await request('/api/music/play?id=' + track.id)).json();
  assert.match(playback.data.format.mime_type, /^audio\//);
  console.log('已解析 ' + playback.data.format.mime_type + ' 音轨。');
  const audio = await request(playback.data.stream_url, { Range: 'bytes=0-1023' });
  const reader = audio.body.getReader();
  try {
    const { value } = await reader.read();
    assert.ok(value?.byteLength, '音频响应为空。');
    assert.equal(audio.status, 206, '上游未支持 Range。');
    assert.match(audio.headers.get('content-range') || '', /^bytes 0-\d+\//);
    console.log('分段音频检查通过。');
  } finally { await reader.cancel(); }
}

run().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
