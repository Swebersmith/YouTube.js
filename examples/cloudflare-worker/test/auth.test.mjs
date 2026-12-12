import { test, after } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { runtime } from './runtime.mjs';
import { upstream, id } from './fixtures.mjs';

const origin = 'https://worker.example';
const callback = '/api/auth/google/callback';
const scope = 'https://www.googleapis.com/auth/youtube.readonly';
const appKeys = { GOOGLE_CLIENT_ID:'test.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET:'secret-for-local-tests' };
const calls = [];
const music = upstream(calls);
const grants = [];
let rejectedRequests = 0;
const app = runtime(async req=>{
  if(req.url==='https://oauth2.googleapis.com/token'){
    const form = new URLSearchParams(await req.text());
    grants.push(form);
    const code=form.get('code');
    if(code==='bad')return new Response('private upstream message',{status:401});
    return Response.json({ access_token:'google-secret-access-token-'+code,expires_in:3600,token_type:'Bearer',
      scope:code==='wrong-scope'?'openid':scope });
  }
  // Simulate a song available only to a legitimately authorized listener.
  if(new URL(req.url).pathname.endsWith('/player')) {
    const {videoId} = await req.clone().json();
    if(videoId==='private1234' && !req.headers.has('authorization')) {
      return Response.json({playabilityStatus:{status:'LOGIN_REQUIRED'}});
    }
    if(req.headers.get('authorization')==='Bearer google-secret-access-token-rejected') {
      rejectedRequests++;
      return new Response('private upstream message',{status:403});
    }
  }
  return music(req);
},appKeys);
const unconfigured=runtime(music);
after(async()=>{await Promise.all([app.close(),unconfigured.close()]);});

const status = async cookie => (await (await app.fetch('/api/auth/status',{headers:{cookie}})).json()).data;
function post(path,cookie,site=origin) {
  return app.fetch('/api/auth/'+path,{method:'POST',headers:{origin:site,cookie,'Content-Type':'application/json'},body:'{}'});
}
async function begin() {
  const r = await app.fetch('/api/auth/google/login');
  assert.equal(r.status,303);
  const target = new URL(r.headers.get('location'));
  const cookie = r.headers.get('set-cookie').split(';')[0];
  const params=target.searchParams;
  assert.equal(target.origin,'https://accounts.google.com');
  assert.equal(params.get('redirect_uri'),origin+callback);
  assert.equal(params.get('scope'),scope);
  assert.equal(params.get('code_challenge_method'),'S256');
  assert.equal(params.has('client_secret'),false);
  return {cookie,state:params.get('state'),challenge:params.get('code_challenge')};
}
async function signIn(code) {
  const {cookie,state,challenge}=await begin();
  const res=await app.fetch(callback+'?state='+state+'&code='+code,{headers:{cookie,'Sec-Fetch-Site':'cross-site'}});
  assert.equal(res.status,303);
  assert.equal(res.headers.get('location'),origin+'/#auth/success');
  const form=grants.at(-1);
  assert.equal(form.get('redirect_uri'),origin+callback);
  assert.equal(form.get('client_secret'),appKeys.GOOGLE_CLIENT_SECRET);
  assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'),challenge);
  const output=res.headers.getSetCookie().find(c=>c.startsWith('__Host-ytm_session='));
  assert.match(output,/HttpOnly; Secure; SameSite=Lax/);
  assert.doesNotMatch(output,/google-secret/);
  return output.split(';')[0];
}

test('no credentials fails closed, cross-origin and mismatched OAuth requests are rejected', async()=>{
  assert.equal((await (await unconfigured.fetch('/api/auth/status')).json()).data.configured,false);
  assert.equal((await unconfigured.fetch('/api/auth/google/login')).status,503);
  assert.equal((await app.fetch('/api/auth/google/login',{headers:{'Sec-Fetch-Site':'cross-site'}})).status,403);
  const {cookie,state}=await begin();
  assert.equal((await app.fetch(callback+'?code=missing&state='+state)).status,400);
  assert.equal((await app.fetch(callback+'?code=abc&state=invalid',{headers:{cookie}})).status,400);
  assert.equal(grants.length,0);
  for(const [query,result] of [['error=access_denied','cancelled'],['code=bad','failed'],['code=wrong-scope','denied']]) {
    const r=await app.fetch(callback+'?state='+state+'&'+query,{headers:{cookie}});
    assert.equal(r.headers.get('location'),origin+'/#auth/'+result);
    assert.equal(r.headers.getSetCookie().some(c=>c.includes('ytm_session')),false);
    assert.equal(r.headers.get('referrer-policy'),'no-referrer');
  }
});

test('two Google sessions use separate grants, including media, and cannot write history', async()=>{
  const a=await signIn('a'), b=await signIn('b');
  assert.equal((await status(a)).authenticated,true);
  const get=(path,cookie)=>app.fetch('/api/music/'+path,{headers:{cookie}});
  const pub=await get('play?id='+id,'');
  assert.equal(pub.status,200);
  for(const [cookie,label] of [[a,'a'],[b,'b']]){
    const result=await get('play?id='+id,cookie);
    assert.equal(result.status,200);
    assert.doesNotMatch(await result.text(),/google-secret|test\.apps\.googleusercontent/);
    assert.equal(calls.findLast(c=>c.body?.videoId).headers.get('authorization'),'Bearer google-secret-access-token-'+label);
    assert.equal((await get('getLibrary',cookie)).status,200);
    assert.equal((await app.fetch('/api/music/addToWatchHistory',{method:'POST',headers:{cookie,origin,'Content-Type':'application/json'},body:JSON.stringify({id})})).status,403);
  }
  const privatePath='play?id=private1234';
  assert.equal((await get(privatePath,'')).status,422);
  assert.equal((await get(privatePath,a)).status,200);
  assert.equal((await get(privatePath,'')).status,422);
  assert.equal((await app.fetch('/api/music/'+privatePath,{headers:{cookie:a,origin:'https://other.example'}})).status,422);
  const data=await (await get('stream?id=private1234',a)).text();
  assert.equal(data,'012345678');
  assert.equal(calls.at(-1).headers.has('authorization'),false);
  assert.equal(calls.at(-1).headers.has('cookie'),false);
  assert.equal(calls.filter(c=>!c.url.pathname.startsWith('/youtubei/v1/')).some(c=>c.headers.has('authorization')),false);
  assert.equal((await post('logout',a)).status,200);
  assert.equal((await status(a)).authenticated,false);
  assert.equal((await status(b)).authenticated,true);
});

test('API tokens can be replaced and revoked, logout closes both credentials',async()=>{
  const cookie=await signIn('client');
  assert.equal((await post('token',cookie,'https://other.example')).status,403);
  assert.equal((await post('token','')).status,401);
  const issue=async()=> (await (await post('token',cookie)).json()).data.token;
  const use=token=>app.fetch('/api/music/getLibrary',{headers:{Authorization:'Bearer '+token}});
  const first=await issue();
  assert.match(first,/^ytm_v1\./);
  assert.equal((await use(first)).status,200);
  assert.equal((await use(first.slice(0,-6)+'abcdef')).status,401);
  const second=await issue();
  assert.equal((await use(first)).status,401);
  assert.equal((await use(second)).status,200);
  assert.equal((await post('revoke',cookie)).status,200);
  assert.equal((await use(second)).status,401);
  assert.equal((await status(cookie)).authenticated,true);
  const third=await issue();
  assert.equal((await post('logout',cookie)).status,200);
  assert.equal((await use(third)).status,401);
  assert.equal((await post('token',cookie)).status,401);
});

test('an existing backend OAuth grant is scoped to Music, invalid access is never silently downgraded',async()=>{
  const raw='google-secret-access-token-';
  const play=(name,extra={})=>unconfigured.fetch('/api/music/play?id=private1234',{headers:{'X-Google-Access-Token':raw+name,...extra}});
  assert.equal((await play('example')).status,200);
  assert.equal(calls.findLast(c=>c.body?.videoId).headers.get('authorization'),'Bearer '+raw+'example');
  assert.equal((await play('example',{origin})).status,400);
  const rejected=await app.fetch('/api/music/play?id=private1234',{headers:{'X-Google-Access-Token':raw+'rejected'}});
  assert.equal(rejected.status,403);
  assert.doesNotMatch(await rejected.text(),/private upstream|google-secret/);
});

test('browser login rejection uses public playback only for available music, including range requests',async()=>{
  const cookie = await signIn('rejected');
  const before = rejectedRequests;
  const path = '/api/music/play?id='+id+'&check=true';
  const res = await app.fetch(path,{headers:{cookie}});
  assert.equal(res.status,200);
  assert.equal(res.headers.get('x-music-access'),'public-fallback');
  const track=(await res.json()).data;
  assert.equal(track.public_fallback,true);
  assert.equal(track.end_accessible,true);
  assert.equal(track.stream_url,'/api/music/stream?id='+id+'&itag=140&public=true');
  assert.equal(track.preview_url,track.stream_url+'&preview=true');
  const stream=await app.fetch(track.stream_url,{headers:{cookie,range:'bytes=3-6'}});
  assert.equal(stream.status,206);
  assert.equal(await stream.text(),'3456');
  assert.equal(rejectedRequests,before+1);
  assert.equal((await status(cookie)).authenticated,true);
  assert.equal((await app.fetch('/api/music/play?id=private1234',{headers:{cookie}})).status,422);
  const key=(await (await post('token',cookie)).json()).data.token;
  const strict=await app.fetch(path,{headers:{Authorization:'Bearer '+key}});
  assert.equal(strict.status,403);
  assert.equal((await strict.json()).error.code,'GOOGLE_GRANT_REJECTED');
  const pub=(await (await app.fetch(path)).json()).data;
  assert.equal(pub.public_fallback,undefined);
  assert.equal(pub.stream_url,'/api/music/stream?id='+id+'&itag=140');
});
