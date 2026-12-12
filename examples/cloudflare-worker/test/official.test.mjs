import {test} from 'node:test';
import assert from 'node:assert/strict';
import {officialPlayer} from '../public/official.js';

test('the official player follows full-length events from the active, trusted frame only',t=>{
  const origin='https://www.youtube-nocookie.com';
  let frame, receive, ended=0;
  const commands=[];
  const link={}, sample={}, note={};
  const slot={replaceChildren(child){frame=child;}};
  const panel={querySelector(selector) {
    return {'.video-slot':slot,'[role=status]':note,a:link,'[data-do=sample]':sample}[selector];
  }};
  globalThis.location={origin:'https://music.example'};
  globalThis.document={
    querySelector:()=>panel,
    createElement:()=>({contentWindow:{postMessage(json,target) {
      assert.equal(target,origin);
      commands.push(JSON.parse(json));
    }}})
  };
  globalThis.window={addEventListener(type,handler){receive=handler;}};
  const player=officialPlayer({onState(){},onTime(){},onEnd(){ended++;},onVolume(){}});
  t.after(()=>{
    player.close();
    for(const key of ['location','document','window'])delete globalThis[key];
  });
  const track={id:'abcdefghijk',title:'Track'};
  player.open(track,{start:52.7,volume:0.6,muted:false});
  const src=new URL(frame.src);
  assert.equal(src.origin,origin);
  assert.equal(src.pathname,'/embed/'+track.id);
  assert.equal(src.searchParams.get('start'),'52');
  assert.equal(src.searchParams.get('origin'),location.origin);
  assert.equal(link.href,'https://music.youtube.com/watch?v='+track.id);
  assert.equal(sample.hidden,true);
  const source=frame.contentWindow;
  const emit=(event,info,extra={})=>receive({origin,source,data:JSON.stringify({event,info}),...extra});
  emit('onReady');
  emit('onStateChange',0);
  assert.equal(ended,0);
  emit('infoDelivery',{currentTime:125,duration:231,playerState:1});
  assert.equal(player.position,125);
  assert.equal(player.duration,231);
  assert.equal(player.playing,true);
  player.seek(195);
  assert.equal(commands.at(-1).func,'seekTo');
  assert.deepEqual(commands.at(-1).args,[195,true]);
  emit('onStateChange',0,{origin:'https://untrusted.example'});
  emit('onStateChange',0,{source:{}});
  assert.equal(ended,0);
  emit('onStateChange',0);
  emit('onStateChange',0);
  assert.equal(ended,1);
  player.open(track,{sample:true,volume:1,muted:false});
  assert.equal(sample.hidden,false);
  emit('onStateChange',1);
  assert.equal(player.playing,false);
  emit('onError',150,{source:frame.contentWindow});
  assert.match(note.textContent,/不允许嵌入/);
  player.close();
  assert.equal(panel.hidden,true);
  assert.equal(frame,undefined);
});
