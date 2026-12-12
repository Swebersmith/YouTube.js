// A visible, privacy-enhanced YouTube frame. No OAuth credentials or
// media URLs cross the iframe boundary. Only the selected video ID is used.
const origin = 'https://www.youtube-nocookie.com';

export function officialPlayer({onState, onTime, onEnd, onVolume}) {
  const panel = document.querySelector('#official');
  const slot = panel.querySelector('.video-slot');
  const note = panel.querySelector('[role=status]');
  const link = panel.querySelector('a');
  let frame, handshake, timeout, ready, played, state, seconds, length, volume, muted;
  let sequence = 0;

  function send(message) {
    frame?.contentWindow?.postMessage(JSON.stringify({...message,id:sequence,channel:'widget'}),origin);
  }
  function command(func,...args) {
    send({event:'command',func,args});
  }
  function adjust(level,silent) {
    volume=level;
    muted=silent;
    if(!ready)return;
    command('setVolume',Math.round(level*100));
    command(silent?'mute':'unMute');
  }
  function close() {
    clearInterval(handshake);
    clearTimeout(timeout);
    frame=null;
    ready=false;
    played=false;
    state=-1;
    seconds=length=0;
    slot.replaceChildren();
    panel.hidden=true;
  }
  function failed(message) {
    clearInterval(handshake);
    clearTimeout(timeout);
    note.textContent=message;
    state=-1;
    onState(-1);
  }
  function changed(next) {
    if(!frame || state===next || ![-1,0,1,2,3,5].includes(next))return;
    state=next;
    if(next===1) {
      played=true;
      clearTimeout(timeout);
      note.textContent='正在使用 YouTube 官方播放器';
    } else if(next===2)note.textContent='已暂停';
    else if(next===3)note.textContent='正在缓冲…';
    else if(next===0 && played) {
      played=false;
      onEnd();
      return;
    }
    onState(next);
  }
  window.addEventListener('message',event=>{
    if (!frame || event.origin!==origin || event.source!==frame.contentWindow) return;
    let packet;
    try { packet=typeof event.data==='string'?JSON.parse(event.data):event.data; } catch { return; }
    if (!packet || typeof packet!=='object')return;
    const info=packet.info;
    if(packet.event==='onReady' && !ready) {
      clearInterval(handshake);
      ready=true;
      for(const name of ['onStateChange','onError','onAutoplayBlocked']) command('addEventListener',name);
      adjust(volume,muted);
      if(state!==1) {
        note.textContent='如未自动播放，请点画面中央的播放键。';
        onState(-1);
      }
    }
    if(packet.event==='onStateChange')changed(info);
    if(packet.event==='onAutoplayBlocked')failed('浏览器需要你点一下画面中的播放键。');
    if(packet.event==='onError') {
      failed([101,150].includes(info) ? '此曲不允许嵌入播放，请在 YouTube Music 打开。'
        : '官方播放器暂时无法播放此曲，请检查网络或在 YouTube Music 打开。');
    }
    if((packet.event==='initialDelivery'||packet.event==='infoDelivery') && info) {
      if(Number.isFinite(info.duration) && info.duration>0)length=info.duration;
      if(Number.isFinite(info.currentTime) && info.currentTime>=0)seconds=info.currentTime;
      changed(info.playerState);
      if(ready && Number.isFinite(info.volume) && typeof info.muted==='boolean') {
        volume=Math.min(1,Math.max(0,info.volume/100));
        muted=info.muted;
        onVolume(volume,muted);
      }
      if(frame)onTime();
    }
  });

  function open(track, options) {
    if(!/^[\w-]{11}$/.test(track.id))throw new Error('曲目编号无效');
    close();
    sequence++;
    volume=options.volume;
    muted=options.muted;
    panel.hidden=false;
    link.href='https://music.youtube.com/watch?v='+track.id;
    panel.querySelector('[data-do=sample]').hidden=!options.sample;
    note.textContent='正在连接 YouTube…';
    const src=new URL('/embed/'+track.id,origin);
    src.search=new URLSearchParams({
      origin:location.origin, enablejsapi:'1', playsinline:'1', controls:'1', autoplay:'1', hl:'zh-CN',
      ...(options.start>0?{start:Math.floor(options.start).toString()}:{})
    });
    frame=document.createElement('iframe');
    frame.title='YouTube · '+track.title;
    frame.allow='autoplay; encrypted-media; fullscreen; picture-in-picture';
    frame.referrerPolicy='strict-origin-when-cross-origin';
    frame.allowFullscreen=true;
    frame.src=src.href;
    slot.replaceChildren(frame);
    handshake=setInterval(()=>send({event:'listening'}),300);
    timeout=setTimeout(()=>{
      if(state!==1)failed(ready?'如未开始播放，请点画面或在 YouTube Music 打开。':'无法连接官方播放器，请确认设备能访问 YouTube。');
    },12000);
  }
  return {
    open,close,adjust,
    get active(){return !!frame;},
    get playing(){return !!frame&&state===1;},
    get duration(){return length||0;},
    get position(){return seconds||0;},
    seek(time){command('seekTo',time,true);},
    play(){command('playVideo');},
    pause(){command('pauseVideo');}
  };
}
