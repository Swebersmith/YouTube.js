import { test, after } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { Clients } from 'youtubei.js';
import { runtime } from './runtime.mjs';
import { upstream, id } from './fixtures.mjs';

const calls = [];
const app = runtime(upstream(calls), { CORS_ORIGINS: 'https://ui.example' });
const keys = { API_KEY: 'read-key', ADMIN_KEY: 'admin-key', YOUTUBE_COOKIE: 'SAPISID=private' };
const secured = runtime(upstream(calls), keys);
const admin = { Authorization: 'Bearer admin-key' };
const read = { Authorization: 'Bearer read-key' };
after(async () => { await Promise.all([app.close(), secured.close()]); });
const post = (data, auth = {}) => ({ method: 'POST', headers: { 'Content-Type': 'application/json', ...auth }, body: JSON.stringify(data) });
async function data(path, options, runtime = app) {
  const result = await runtime.fetch('/api/music/' + path, options);
  const json = await result.json();
  assert.equal(result.status, 200, JSON.stringify(json.error));
  assert.equal(json.ok, true);
  return json.data;
}

test('registry exposes every public Music method and no general purpose YouTube routes', async () => {
  const paths = (await (await app.fetch('/openapi.json')).json()).paths;
  const health = await (await app.fetch('/health')).json();
  const catalog = (await (await app.fetch('/api/music')).json()).data;
  const auth = (await (await app.fetch('/api/auth')).json()).data;
  assert.equal(health.operations, catalog.length);
  assert.equal(health.auth_operations, auth.length);
  assert.deepEqual([...catalog,...auth].map(entry => entry.path), Object.keys(paths));
  for (const path of Object.keys(paths)) assert.match(path,/^\/api\/(music|auth)\//);
  assert.ok(paths['/api/auth/google/login'].get && paths['/api/auth/token'].post);
  for (const [name, desc] of Object.entries(Object.getOwnPropertyDescriptors(Clients.Music.prototype))) {
    if (name !== 'constructor' && typeof desc.value === 'function') assert.ok(paths['/api/music/' + name]?.get, name);
  }
  assert.ok(!paths['/api/music/updateWatchTime'].get);
  for (const path of ['search','getComments','getChannel','studio/upload','actions/execute','music/constructor','music/session']) {
    assert.equal((await app.fetch('/api/' + path)).status, 404);
  }
});
test('music search returns tracks, artists, albums, durations, tokens and suggestions', async () => {
  const result = await data('search?q=train&type=song');
  assert.equal(calls.at(-1).body.query, 'train');
  assert.ok(calls.at(-1).body.params);
  assert.equal(calls.at(-1).body.context.client.hl, 'zh-CN');
  assert.equal(result.items[0].id, id);
  assert.equal(result.items[0].type, 'song');
  assert.equal(result.items[0].artists[0].id, 'UC_TEST');
  assert.equal(result.items[0].album.id, 'MPRE_TEST');
  assert.equal(result.items[0].duration.seconds, 201);
  assert.equal(result.continuation, 'more+results=');
  const page = await data('search', post({ continuation: result.continuation }));
  assert.equal(calls.at(-1).body.continuation, 'more+results=');
  assert.equal(page.items[0].title, 'Night train');
  assert.equal(page.continuation, null);
  assert.deepEqual((await data('getSearchSuggestions?q=p')).suggestions, ['piano']);
});
test('home, explore, artist, album and playlist pages with several continuation formats', async () => {
  for (const path of ['getHomeFeed','getExplore','getArtist?id=UC_TEST','getArtist?id=UC_TEST&songs=true',
    'getAlbum?id=MPRE_TEST','getPlaylist?id=PL_TEST','getPlaylist?continuation=tracks-page','getHomeFeed?continuation=home-page']) {
    assert.equal((await data(path)).items[0].id, id, path);
  }
});
test('track, queue, related songs, lyrics and missing lyrics', async () => {
  assert.equal((await data('getInfo?id=' + id)).basic_info.title, 'Night train');
  assert.equal((await data('getUpNext?id=' + id)).playlist_id, 'RD_TEST');
  assert.equal((await data('getUpNext?id=' + id + '&playlist_id=RD_TEST&continuation=queue-page')).items[0].id, id);
  assert.equal((await data('getRelated?id=' + id)).items[0].id, id);
  assert.equal((await data('getLyrics?id=' + id)).lyrics, 'fixture line');
  assert.equal((await data('getTab?id=' + id + '&tab=Up%20next')).type, 'MusicQueue');
  assert.equal((await app.fetch('/api/music/getLyrics?id=nolyrics123')).status, 404);
  assert.ok(calls.filter(c => c.body).every(c => c.body.context.client.clientName === 'WEB_REMIX'));
});
test('audio selection, DASH, restricted tracks and rejection of muxed video', async () => {
  const list = await data('formats?id=' + id);
  assert.equal(list.formats.length, 1);
  assert.equal(list.formats[0].itag, 140);
  const result = await data('play?id=' + id);
  assert.equal(result.format.itag, 140);
  assert.equal(result.stream_url, '/api/music/stream?id=' + id + '&itag=140');
  const dash = await app.fetch('/api/music/dash?id=' + id);
  assert.equal(dash.status, 200);
  const mpd = await dash.text();
  assert.match(mpd, /audio\/mp4/);
  assert.doesNotMatch(mpd, /video\/mp4/);
  assert.equal((await app.fetch('/api/music/play?id=' + id + '&itag=18')).status, 422);
  assert.equal((await app.fetch('/api/music/play?id=noaccess123')).status, 422);
  const sabr = await app.fetch('/api/music/play?id=onlysabr123');
  assert.equal(sabr.status, 422);
  assert.equal((await sabr.json()).error.details.sabr, true);
});
test('QuickJS deciphers a signed URL inside workerd using an extracted script', async () => {
  const r = await app.fetch('/api/music/play?id=decipher123');
  const result = await r.json();
  assert.equal(r.status, 200, JSON.stringify(result));
  const url = new URL(result.data.url);
  assert.equal(url.searchParams.get('n'), 'changed');
  assert.equal(url.searchParams.get('sig'), 'dcba');
  assert.equal(calls.findLast(c => c.body?.playbackContext).body.playbackContext.contentPlaybackContext.signatureTimestamp, 12345);
});
test('media relays a single range, HEAD, 416 and attachment without cookies', async () => {
  const path = '/api/music/stream?id=' + id;
  const partial = await app.fetch(path, { headers: { range: 'bytes=2-4', cookie: 'test=private' } });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), 'bytes 2-4/9');
  assert.equal(partial.headers.get('set-cookie'), null);
  assert.equal(calls.at(-1).headers.get('cookie'), null);
  assert.equal(await partial.text(), '234');
  const head = await app.fetch(path, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.equal((await app.fetch(path, { headers: { range: 'bytes=9-' } })).status, 416);
  assert.equal((await app.fetch(path, { headers: { range: 'bytes=0-1,3-5' } })).status, 416);
  const attachment = await app.fetch('/api/music/download?id=' + id);
  assert.match(attachment.headers.get('content-disposition'), /attachment/);
  assert.equal(await attachment.text(), '012345678');
});
test('browser range playback joins bounded audio blocks and supports seeking to the end', async () => {
  const path = '/api/music/stream?id=longsong123';
  const response = await app.fetch(path, { headers: { Range: 'bytes=0-' } });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 0-1048588/1048589');
  const audio = new Uint8Array(await response.arrayBuffer());
  assert.equal(audio.length, 1048589);
  assert.equal(audio[1048575], 1);
  assert.equal(audio[1048576], 2);
  assert.equal(calls.at(-1).url.searchParams.get('range'), '1048576-1048588');
  const seek = await app.fetch(path, { headers: { Range: 'bytes=-13' } });
  assert.equal(seek.headers.get('content-range'), 'bytes 1048576-1048588/1048589');
  assert.equal((await seek.arrayBuffer()).byteLength, 13);
});
test('checking the tail distinguishes complete audio from previews without changing direct links', async () => {
  const full = await data('play?id=' + id + '&check=true');
  assert.equal(full.end_accessible, true);
  assert.equal((await data('play?id=movedabc123&check=true')).end_accessible,true);
  assert.equal((await data('play?id=redirect123&check=true')).end_accessible,null);
  assert.ok(!calls.some(c => c.url.hostname === 'example.net'));
  const partial = await data('play?id=limited1234&check=true');
  assert.equal(partial.end_accessible, false);
  assert.match(partial.url, /^https:\/\/test.googlevideo.com\//);
  assert.equal(partial.preview_url, partial.stream_url + '&preview=true');
  const response = await app.fetch(partial.preview_url, {headers:{range:'bytes=0-'}});
  assert.equal(response.status, 206);
  assert.equal((await response.arrayBuffer()).byteLength, 576000);
});
test('cover proxy accepts only music image hosts', async () => {
  const covers = runtime(async req => new Response('img', { headers: { 'Content-Type': 'image/jpeg' } }));
  try {
    const url = '/api/music/cover?url=';
    assert.equal((await covers.fetch(url+'https://example.com/image')).status, 400);
    assert.equal((await covers.fetch(url+'https://yt3.googleusercontent.com.evil.example/image')).status, 400);
    assert.equal(await (await covers.fetch(url+'https://yt3.googleusercontent.com/image')).text(), 'img');
  } finally { await covers.close(); }
});
test('media refuses foreign destinations and redirects', async () => {
  for (const id of ['badmedia123','redirect123']) {
    const res = await app.fetch('/api/music/stream?id=' + id);
    assert.equal(res.status, 502);
    assert.equal((await res.json()).error.code, 'INVALID_MEDIA_HOST');
  }
  assert.ok(!calls.some(c => c.url.hostname === 'example.net'));
});
test('read and account requests stay isolated, history writes default off', async () => {
  assert.equal((await secured.fetch('/api/music/search?q=test')).status, 401);
  assert.equal((await secured.fetch('/api/music/getLibrary', { headers: read })).status, 403);
  assert.equal((await secured.fetch('/api/music/addToWatchHistory', post({ id }, admin))).status, 403);
  assert.equal((await app.fetch('/api/music/updateWatchTime?id=' + id)).status, 405);
  assert.equal((await data('getLibrary', { headers: admin }, secured)).items[0].id, id);
  assert.equal((await data('getRecap', { headers: admin }, secured)).items[0].id, id);
  const responses = await Promise.all([admin, read].map(headers => data('search?q=train', { headers }, secured)));
  for (const r of responses) assert.doesNotMatch(JSON.stringify(r), /SAPISID|private|admin-key|read-key/);
  assert.deepEqual(calls.slice(-2).map(c => c.headers.has('cookie')).sort(), [false, true]);
});
test('music history only uses an authenticated, explicitly enabled client', async () => {
  const history = runtime(upstream(calls), { ...keys, ENABLE_HISTORY: 'true' });
  try {
    assert.equal((await data('addToWatchHistory', post({ id }, admin), history)).success, true);
    assert.equal(calls.at(-1).url.hostname, 'music.youtube.com');
    assert.equal((await data('updateWatchTime', post({ id, seconds: 24 }, admin), history)).success, true);
    assert.equal(calls.at(-1).url.searchParams.get('st'), '24.000');
    assert.equal(calls.at(-1).url.searchParams.get('c'), 'web_remix');
  } finally { await history.close(); }
});
test('validation, CORS and sanitized upstream failures', async () => {
  for (const path of ['search','play?id=bad','search?q=x&type=html','search?q=x&q=y','search?q=x&continuation=z',
    'getInfo?id=' + id + '&client=WEB','play?id=' + id + '&url=https://example.net']) {
    assert.equal((await app.fetch('/api/music/' + path)).status, 400);
  }
  assert.equal((await app.fetch('/api/music/search', post({ q: 'a'.repeat(80000) }))).status, 413);
  const options = await app.fetch('/api/music/search', { method: 'OPTIONS', headers: { Origin: 'https://ui.example' } });
  assert.equal(options.status, 204);
  assert.equal(options.headers.get('access-control-allow-origin'), 'https://ui.example');
  const res = await app.fetch('/api/music/search?q=blocked', { headers: { Origin: 'https://elsewhere.example' } });
  assert.equal(res.headers.get('access-control-allow-origin'), null);
  assert.equal(res.status, 502);
  assert.doesNotMatch(await res.text(), /private details/);
});
test('deployment smoke script checks the entire search-to-audio path against workerd', async () => {
  const base = await app.ready();
  const { stdout } = await promisify(execFile)(process.execPath, ['scripts/smoke.mjs', base.href], {
    env: { ...process.env, API_KEY: '' }, timeout: 12_000
  });
  assert.match(stdout, /分段音频检查通过/);
});

test('standard CDN Range requires exact Content-Range and works for both tail and seek',async()=>{
  const normal=upstream([]);
  const player=runtime(async request=>{
    const url=new URL(request.url);
    if(!url.hostname.endsWith('.googlevideo.com')) return normal(request);
    if(url.searchParams.has('range'))return new Response(null,{status:400});
    const [,a,b]=request.headers.get('range').match(/^bytes=(\d+)-(\d+)$/);
    return new Response('012345678'.slice(+a,+b+1),{status:206,headers:{
      'content-type':'audio/mp4','content-range':'bytes '+a+'-'+b+'/9'
    }});
  });
  try {
    const song=await data('play?id='+id+'&check=true',{},player);
    assert.equal(song.end_accessible,true);
    assert.equal(await (await player.fetch(song.stream_url,{headers:{Range:'bytes=6-'}})).text(),'678');
  } finally { await player.close(); }
});

test('timed lyrics select a matching version, parse offsets and fallback to Music',async()=>{
  const normal=upstream([]);
  const matches=[];
  const site=runtime(async request=>{
    const url=new URL(request.url);
    if(url.hostname!=='lrclib.net') return normal(request);
    matches.push({url,headers:request.headers});
    const track={trackName:'Music',artistName:'Quartet',syncedLyrics:'[00:02]wrong\n[00:13]song',duration:160};
    return Response.json([track,{...track,duration:201,syncedLyrics:'[offset:+100]\n[00:11.12][00:32.043]A\n[00:15.5]B'}]);
  });
  try {
    const path='getLyrics?id='+id+'&title=Music&artist=Quartet&duration=';
    const good=await data(path+'200',{headers:{cookie:'private=secret'}},site);
    assert.deepEqual(good.lines,[{time:11.02,text:'A'},{time:15.4,text:'B'},{time:31.943,text:'A'}]);
    assert.equal(good.source,'LRCLIB');
    assert.equal(matches[0].headers.get('cookie'),null);
    assert.equal(matches[0].headers.get('authorization'),null);
    assert.deepEqual([...matches[0].url.searchParams.keys()],['track_name','artist_name']);
    assert.equal((await data(path+'300',{},site)).lyrics,'fixture line');
  } finally { await site.close(); }
});

test('whole track accepts only exact sequential audio and rejects incomplete or mixed modes',async()=>{
  const path='/api/music/stream?id='+id+'&whole=true';
  const full=await app.fetch(path);
  assert.equal(full.status,200);
  assert.equal(await full.text(),'012345678');
  assert.equal(full.headers.get('set-cookie'),null);
  assert.equal((await app.fetch(path+'&preview=true')).status,400);
  assert.equal((await app.fetch(path,{headers:{range:'bytes=0-'}})).status,400);
  const normal=upstream([]);
  const truncated=runtime(req=>new URL(req.url).hostname.endsWith('.googlevideo.com')
    ? new Response('012',{headers:{'Content-Type':'audio/mp4','Content-Length':'3'}}):normal(req));
  try {
    const res=await truncated.fetch(path);
    assert.equal(res.status,502);
    assert.equal((await res.json()).error.code,'FULL_TRACK_UNAVAILABLE');
  }finally{await truncated.close();}
});

test('Music SABR stops on provider verification rejection and uses no browser credentials',async()=>{
  const normal=upstream([]);
  const requests=[];
  const site=runtime(async req=>{
    const url=new URL(req.url);
    if (url.hostname==='test.googlevideo.com') {
      if(url.pathname!=='/sabr')return new Response(null,{status:403});
      requests.push(req);
      // UMP stream protection status part, length 2, status REJECTED.
      return new Response(new Uint8Array([58,2,8,3]),{headers:{'Content-Type':'application/vnd.yt-ump'}});
    }
    const res=await normal(req);
    if (!url.pathname.endsWith('/player'))return res;
    const result=await res.json();
    result.streamingData.serverAbrStreamingUrl='https://test.googlevideo.com/sabr';
    result.playerConfig={mediaCommonConfig:{mediaUstreamerRequestConfig:{videoPlaybackUstreamerConfig:'CAI='}}};
    return Response.json(result);
  });
  try {
    const r=await site.fetch('/api/music/stream?id='+id+'&whole=true',{headers:{cookie:'private=secret'}});
    const error=(await r.json()).error;
    assert.equal(error.code,'PLAYBACK_VERIFICATION_REQUIRED',JSON.stringify(error));
    assert.equal(requests.length,1);
    assert.equal(requests[0].method,'POST');
    assert.equal(requests[0].headers.get('authorization'),null);
    assert.equal(requests[0].headers.get('cookie'),null);
  }finally{await site.close();}
});
