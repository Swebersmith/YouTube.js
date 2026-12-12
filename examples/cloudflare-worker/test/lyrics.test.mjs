import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cueIndex} from '../public/lyrics.js';
import {runtime} from './runtime.mjs';

test('line highlight follows time, backward jumps and instrumental intros',()=>{
  const lines=[{time:13.02},{time:28.2},{time:185.5}];
  assert.equal(cueIndex([],10),-1);
  assert.equal(cueIndex(lines,13),-1);
  assert.equal(cueIndex(lines,13.02),0);
  assert.equal(cueIndex(lines,211),2);
  assert.equal(cueIndex(lines,98),1);
  assert.equal(cueIndex(lines,28.199),0);
});

test('simplified Chinese titles also match traditional Chinese timestamps',async()=>{
  const site=runtime(async req=>{
    const url=new URL(req.url);
    if(url.hostname!=='lrclib.net') return new Response(null,{status:404});
    if(url.searchParams.get('track_name')!=='遇見')return Response.json([]);
    return Response.json([{trackName:'遇見',artistName:'孫燕姿',duration:210,syncedLyrics:'[00:10]A\n[00:32]B'}]);
  });
  try {
    const params=new URLSearchParams({id:'bGRFDm7pW50',title:'遇见',artist:'孙燕姿',duration:210});
    const result=await (await site.fetch('/api/music/getLyrics?'+params)).json();
    assert.equal(result.data?.lines?.[1].time,32);
  }finally{await site.close();}
});
