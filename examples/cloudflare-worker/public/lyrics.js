// Times are in seconds. Keep a single active cue across seeks and track changes.
export function cueIndex(lines,position) {
  let left=0, right=lines.length;
  while(left<right) {
    const mid=(left+right)>>1;
    if(lines[mid].time<=position)left=mid+1;
    else right=mid;
  }
  return left-1;
}

export function lyricView(root,data,{seek,time,position,duration}) {
  const verse=root.querySelector('.verse');
  const info=root.querySelector('.lyric-info');
  const follow=root.querySelector('[data-do="follow"]');
  const source=data.source || 'YouTube Music';
  let lines=data.lines;
  const synced=!!lines?.length;
  if(!synced) {
    const plain=data.lyrics.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    if(!duration || !plain.length) {
      info.textContent=source+' · 纯文本';
      verse.textContent=data.lyrics;
      return;
    }
    // Untimed lyrics have no reliable cue points. Mark every jump as approximate.
    lines=plain.map((text,i)=>({text,time:duration*i/plain.length}));
  }
  info.textContent=(synced?'逐句同步':'估算时间')+' · '+source;
  info.title=info.textContent;
  const buttons=lines.map(({text,time:seconds})=>{
    const el=document.createElement('button');
    el.type='button';
    el.className='cue';
    const stamp=document.createElement('span');
    stamp.textContent=(synced?'':'≈')+time(seconds);
    el.append(stamp,document.createTextNode(text));
    el.onclick=()=>{
      if(seek(seconds)!==false)resume(seconds);
    };
    return el;
  });
  verse.replaceChildren(...buttons);
  let active=-1, timer;
  const motion=matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth';
  function center(behavior=motion) {
    const el=buttons[active];
    if(!el || !follow.hidden)return;
    verse.scrollTo({top:el.offsetTop-(verse.clientHeight-el.offsetHeight)/2,behavior});
  }
  function update(seconds,force=false) {
    const next=cueIndex(lines,seconds);
    if(!force && next===active)return;
    buttons[active]?.removeAttribute('aria-current');
    active=next;
    buttons[active]?.setAttribute('aria-current','true');
    if(active<0 && follow.hidden)verse.scrollTop=0;
    else center(force?'instant':motion);
  }
  function resume(seconds) {
    clearTimeout(timer);
    follow.hidden=true;
    update(seconds,true);
  }
  function browse() {
    clearTimeout(timer);
    follow.hidden=false;
    timer=setTimeout(()=>resume(position()),4500);
  }
  for(const type of ['touchmove','wheel','keydown'])verse.addEventListener(type,browse,{passive:true});
  follow.onclick=()=>resume(position());
  update(position(),true);
  return {update,dispose(){clearTimeout(timer);}};
}
