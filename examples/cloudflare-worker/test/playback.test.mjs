import {test} from 'node:test';
import assert from 'node:assert/strict';
import {wholeAudio} from '../public/playback.js';

test('site accepts only a complete same-origin track and never selects preview during recovery',async t=>{
  globalThis.location={origin:'https://music.example'};
  t.after(()=>{delete globalThis.location;});
  const controller=new AbortController();
  const track={id:'kXmM_qiOwrs',stream_url:'/api/music/stream?id=kXmM_qiOwrs&itag=251&public=true',
    format:{content_length:9}};
  const get=t.mock.method(globalThis,'fetch',async (url,init)=>{
    assert.equal(url.search, '?id=kXmM_qiOwrs&itag=251&public=true&whole=true');
    assert.equal(init.signal,controller.signal);
    return new Response('012345678',{headers:{'Content-Type':'audio/webm'}});
  });
  const result=await wholeAudio(track,controller.signal);
  assert.equal(result.size,9);
  for(const stream_url of [track.stream_url+'&preview=true','https://other.example'+track.stream_url]){
    assert.equal(await wholeAudio({...track,stream_url},controller.signal),undefined);
  }
  assert.equal(get.mock.callCount(),1);
  get.mock.mockImplementation(async()=>new Response('012',{headers:{'Content-Type':'audio/mp4'}}));
  assert.equal(await wholeAudio(track,controller.signal),undefined);
  get.mock.mockImplementation(async()=>Response.json({error:{code:'PLAYBACK_VERIFICATION_REQUIRED'}},{status:422}));
  await assert.rejects(wholeAudio(track,controller.signal),{code:'PLAYBACK_VERIFICATION_REQUIRED'});
});
