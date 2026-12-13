import {wholeAudio} from './playback.js';
import { lyricView } from './lyrics.js';
import { accountPanel } from './account.js';
import { icon } from './icons.js';
import { landscape } from './landscape.js';
import { featured, albums, ambient, piano } from './library.js';

const $ = selector => document.querySelector(selector);
const view = $('#view'), drawer = $('#drawer'), modal = $('#modal'), audio = $('#audio');
const query = $('#query'), suggestions = $('#suggestions');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const time = v => Math.floor(v/60) + ':' + String(Math.floor(v%60)).padStart(2,'0');
const artists = t => t.artists?.map(a => a.name).filter(Boolean).join(' / ') || t.subtitle || '';
const mixes = [
  {title:'落日漫游', desc:'把今天的最后一缕阳光，留给华语旋律。', tracks:featured},
  {title:'午夜散步', desc:'戴上耳机，跟着松弛的节拍慢慢走。', tracks:ambient},
  {title:'琴键微光', desc:'一段纯净的钢琴独奏，给思绪留白。', tracks:piano}
];
const categories = {song:'歌曲',album:'专辑',artist:'歌手',playlist:'歌单',video:'视频原声'};
const entities = {artist:'getArtist',album:'getAlbum',playlist:'getPlaylist'};
const cards = new Map(albums.map(a => [a.id,a]));
const read = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem('ytm:'+key)) ?? fallback; } catch { return fallback; }
};
function save(key,value) {
  try { localStorage.setItem('ytm:'+key,JSON.stringify(value)); } catch { toast('浏览器存储空间不足，本次更改仅在当前页面有效'); }
}
const lists = read('lists',[]), likes = read('likes',[]), recent = read('recent',[]);
let queue = featured.slice(), current = queue[0], selected, selectedTracks, results = [], slide = 0;
let revision = 0, activeRoute, drawerMode, continuation, loadMore;
let noticeTimer, inputTimer, suggestionRevision = 0;
const observer = new ResizeObserver(([entry]) => {
  if (entry.target.isConnected) landscape(entry.target,slide);
});
function toast(message) {
  $('#notice').textContent = message;
  $('#notice').hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => $('#notice').hidden = true,4300);
}
async function api(method, params={},signal) {
  const next = !!params.continuation;
  // The public catalog and lyrics do not need a Google grant.
  const credentials=['play','getLibrary','getRecap'].includes(method)?'same-origin':'omit';
  const res = await fetch('/api/music/'+method+(next ? '' : '?'+new URLSearchParams(params)), next
    ? {credentials,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(params)} : {credentials,signal});
  const json = await res.json().catch(()=>({}));
  if (!res.ok || !json.ok) {
    const message=json.error?.details?.status==='LOGIN_REQUIRED'
      ? 'YouTube 要求进一步验证，请在 YouTube Music 打开。'
      : json.error?.message || '服务暂时不可用，请稍后重试。';
    throw Object.assign(new Error(message),{code:json.error?.code});
  }
  return json.data;
}
function art(t, cls='') {
  return t?.thumbnail ? `<img class="${cls}" loading="lazy" alt="" src="/api/music/cover?url=${encodeURIComponent(t.thumbnail)}">` : icon('wave');
}
document.addEventListener('error',e=>{
  if(e.target instanceof HTMLImageElement && !e.target.src.endsWith('/logo.svg')) e.target.src='/logo.svg';
},true);
function button(action,label,symbol,cls='',extra='') {
  return `<button data-do="${action}" aria-label="${esc(label)}" title="${esc(label)}" class="${cls}" ${extra}>${icon(symbol)}</button>`;
}
function favorite(t) {
  const liked = likes.some(x=>x.id===t.id);
  return button('like',liked?'取消喜欢':'喜欢', 'heart', liked?'liked':'',`data-id="${esc(t.id)}" aria-pressed="${liked}"`);
}
function byline(t) {
  return `<div class="cut"><b class="cut">${esc(t.title)}</b><div class="sub cut">${esc(artists(t))}</div></div>`;
}
function rows(tracks) {
  return tracks.map((t,i)=>`<div class="song" data-row="${i}" data-id="${esc(t.id)}">
    <button class="number" aria-label="播放 ${esc(t.title)}"><span class="num">${String(i+1).padStart(2,'0')}</span><span class="start">${icon('play')}</span></button>
    <div class="cover">${art(t)}</div>${byline(t)}
    <span class="album sub cut">${esc(t.album?.name)}</span>${favorite(t)}
    <span class="time">${esc(t.duration?.text ?? '–:–')}</span>${button('more','更多操作','more','more')}
  </div>`).join('');
}
function card(t) {
  cards.set(t.id,t);
  return `<a class="card ${t.type==='artist'?'artist':''}" href="#${t.type}/${encodeURIComponent(t.id)}">
    <div class="cover">${art(t)}<span class="hoverplay">${icon('right')}</span></div>
    <b class="cut">${esc(t.title)}</b><div class="cut sub">${esc(artists(t))}</div></a>`;
}
const heading = (title,controls='') => `<div class="heading"><h2>${esc(title)}</h2>${controls}</div>`;
const playAll = (cls='primary', action='all') => `<button class="${cls}" data-do="${action}">${icon('play')}播放全部</button>`;
const empty = (msg, retry=false) => `<div class="empty">${icon('headphone')}${esc(msg)}${retry?'<br><button class="chip" data-do="retry">重新加载</button>':''}</div>`;
function sidebar() {
  const link = (m,i,type) => `<a href="#${type}/${i}"><div class="cover">${art(m.tracks[0])}</div><span class="cut">${esc(m.title)}</span></a>`;
  $('#mixes').innerHTML = mixes.map((m,i)=>link(m,i,'mix')).join('') + lists.map((m,i)=>link(m,i,'list')).join('');
  document.querySelectorAll('nav a').forEach(a => a.classList.toggle('on',a.hash === (location.hash||'#home')));
}
function hero() {
  const m = mixes[slide];
  $('.hero').innerHTML = `<canvas aria-hidden="true"></canvas>
    <div><div class="eyebrow">${icon('wave')}精选歌单<span>DAILY MIX</span></div>
    <h1>${m.title}</h1><p>${m.desc}</p>
    <div class="actions">${playAll('primary','mixPlay')}${button('mixOpen','查看歌单','queue','round')}</div></div>
    <div class="dots">${mixes.map((x,i)=>`<button data-do="slide" data-i="${i}" class="${i===slide?'on':''}" aria-label="${x.title}"></button>`).join('')}</div>`;
  observer.disconnect();
  observer.observe($('.hero canvas'));
}
function home() {
  results = featured;
  view.innerHTML = `<section class="hero"></section>
    ${heading('推荐专辑',button('left','上一组','left','round')+button('right','下一组','right','round'))}
    <div class="rail">${albums.map(card).join('')}</div>
    ${heading('热门单曲',playAll('link'))}${rows(results)}`;
  hero();
}
function collection(title,tracks,tip,detail) {
  results = tracks;
  const toolbar = tracks.length ? playAll() : '';
  view.innerHTML = detail
    ? `<section class="detail"><div class="cover">${art(detail)}</div><div><h1>${esc(title)}</h1><p>${esc(artists(detail))}</p><div class="actions">${toolbar}</div></div></section>`
    : heading(title,toolbar);
  view.insertAdjacentHTML('beforeend',tracks.length ? rows(tracks) : empty(tip));
}
function renderData(items, type, detail) {
  const tracks = items.filter(t=>t?.id && /^[\w-]{11}$/.test(t.id) && !Object.hasOwn(entities,t.type));
  const tiles = items.filter(t=>t?.id && Object.hasOwn(entities,t.type));
  results = tracks.map(t=>({
    ...t, artists:t.artists?.length?t.artists:detail?.artists, thumbnail:t.thumbnail||detail?.thumbnail,
    album:t.album || (detail?.type==='album'? {id:detail.id,name:detail.title} : undefined)
  }));
  const grid = list=>`<div class="grid">${list.map(card).join('')}</div>`;
  let html = results.length ? heading('歌曲',playAll('link'))+rows(results) : '';
  if (type==='search') html += tiles.length ? grid(tiles) : '';
  else for (const kind of Object.keys(entities)) {
    const list = tiles.filter(t=>t.type===kind);
    if (list.length) html+=heading(categories[kind])+grid(list);
  }
  if (continuation) html+='<button data-do="load" class="chip load">加载更多</button>';
  $('#content').innerHTML = html || empty(type==='search'?'没有匹配的结果，试试其他关键词':'暂无可显示的内容');
  highlight();
}
function closeOverlays() {
  $('#sidebar').classList.remove('open');
  $('#shade').hidden = true;
  suggestions.hidden = true;
  ++suggestionRevision;
  if (modal.open) modal.close();
  showDrawer();
}
async function route() {
  const version = ++revision;
  closeOverlays();
  observer.disconnect();
  window.scrollTo(0,0);
  const [name,param='',tab] = (location.hash.slice(1)||'home').split('/');
  activeRoute = name;
  const stored = name==='mix'?mixes:lists;
  sidebar();
  results = [];
  if(name!=='search')query.value='';
  if(name==='home')home();
  else if (name==='likes') collection('我喜欢的',likes,'点一下歌曲旁的爱心，把喜欢的歌收藏到这里。');
  else if (name==='history') collection('最近播放',recent,'播放过的歌曲会显示在这里。');
  else if (name==='queue') collection('播放队列',queue,'队列为空');
  else if (['mix','list'].includes(name) && /^\d+$/.test(param) && stored[param]) {
    const m=stored[param];
    collection(m.title,m.tracks,'点击歌曲右侧的更多按钮，添加到歌单。',m.tracks.length ? {thumbnail:m.tracks[0].thumbnail,subtitle:m.desc||m.tracks.length+' 首歌曲'}:null);
  } else {
    try {
      let method, params = {}, title;
      if(name==='search') {
        const q = decodeURIComponent(param);
        const type = Object.hasOwn(categories,tab)?tab:'song';
        query.value = q;
        title = `<h1 class="page-title">“${esc(q)}” 的搜索结果</h1><div class="tabs">${Object.entries(categories).map(([k,v])=>
          `<a href="#search/${encodeURIComponent(q)}/${k}" class="chip ${k===type?'on':''}">${v}</a>`).join('')}</div>`;
        method='search'; params={q,type};
      } else if(name==='explore') {
        title='<h1 class="page-title">探索音乐</h1>';method='getExplore';
      } else if (Object.hasOwn(entities,name)) {
        title='';method=entities[name];params={id:param};
      } else {location.hash='home';return;}
      view.innerHTML=title+'<div id="content"><div class="empty">'+icon('spin')+'加载中</div></div>';
      const data = await api(method,params);
      if (version!==revision) return;
      let detail;
      if (Object.hasOwn(entities,name)) {
        const h=data.header;
        detail = cards.get(param) || {id:param,type:name,title:h?.title?.text||categories[name],thumbnail:h?.thumbnail?.contents?.[0]?.url,subtitle:h?.subtitle?.text};
        $('#content').insertAdjacentHTML('beforebegin',`<section class="detail"><div class="cover">${art(detail)}</div><div><h1>${esc(detail.title)}</h1><p>${esc(artists(detail))}</p></div></section>`);
      }
      let items = data.items || [];
      continuation = data.continuation;
      renderData(items,name,detail);
      loadMore = async button => {
        button.disabled=true;
        try {
          const page = await api(method,{continuation});
          if (version!==revision) return;
          continuation=page.continuation;
          items = items.concat(page.items||[]);
          renderData(items,name,detail);
        } catch (error) { toast(error.message);button.disabled=false; }
      };
    } catch (err) {
      if(version===revision) ($('#content') || view).innerHTML=empty(err.message,true);
    }
  }
  highlight();
}

function highlight() {
  document.querySelectorAll('.song').forEach(row=>{
    const on = row.dataset.id===current.id;
    row.classList.toggle('active',on);
    const num=row.querySelector('.num');
    if(on && playing()) num.innerHTML=icon('wave');
    else num.textContent=String(+row.dataset.row+1).padStart(2,'0');
    row.querySelector('.start').innerHTML=icon(on&&playing()?'pause':'play');
  });
}
function now() {
  $('#current').innerHTML = `<button data-do="lyrics" class="album-art cover" aria-label="查看歌词">${art(current)}</button>${byline(current)}${favorite(current)}`;
  if ('mediaSession' in navigator && window.MediaMetadata) {
    navigator.mediaSession.metadata = new MediaMetadata({title:current.title, artist:artists(current), album:current.album?.name});
  }
  if(drawerMode) showDrawer(drawerMode);
  updateProgress();
  highlight();
}
let waiting=false, playRevision=0, preview=false, sampleUrl='';
const localFiles = new Map();
let lyrics, pendingSeek, objectURL, playAbort;
function playing(){return !audio.paused;}
function updatePlay() {
  $('#toggle').innerHTML=icon(waiting?'spin':playing()?'pause':'play');
  $('#toggle').setAttribute('aria-label',waiting?'取消加载':playing()?'暂停':'播放');
  document.title=playing()?current.title+' · 声屿':'声屿 · YouTube Music';
  highlight();
}
function requestPlay() {
  const version=playRevision;
  audio.play().catch(e=>{
    if(version===playRevision && e.name==='NotAllowedError') {
      waiting=false;updatePlay();toast('请点击播放按钮继续');
    }
  });
}
function stopPlayback() {
  ++playRevision;
  playAbort?.abort();
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  if(objectURL)URL.revokeObjectURL(objectURL);
  objectURL=null;
  pendingSeek=null;
  preview=false;
  waiting=false;
  $('#notice').hidden=true;
}
function unavailable(message) {
  stopPlayback();
  $('#current .sample')?.remove();
  updatePlay();
  const note=$('#notice');
  note.innerHTML=`<div class="problem">${esc(message)}${button('dismiss','关闭','close')}</div>
    <div class="alternatives">${sampleUrl?'<button data-do="sample">试听 30 秒</button>':''}
    <button data-do="attach">选本地音频</button>
    <a href="https://music.youtube.com/watch?v=${current.id}" target="_blank" rel="noreferrer">官方页面 ↗</a></div>`;
  note.hidden=false;
  clearTimeout(noticeTimer);
  noticeTimer=setTimeout(()=>note.hidden=true,10000);
}
function useAudio(path, sample=false) {
  const src=new URL(path,location.origin);
  if(path!==objectURL && (src.origin!==location.origin||src.pathname!=='/api/music/stream'))throw new Error('音轨地址无效');
  $('#notice').hidden=true;
  preview=sample;
  waiting=true;
  audio.src=src.href;
  updatePlay();
  if(sample || (objectURL && localFiles.has(current.id)))$('#current b').insertAdjacentHTML('afterbegin','<span class="sample">'+(sample?'试听':'本地')+'</span>');
  requestPlay();
}
function chooseFile(t,tracks) {
  const picker=document.createElement('input');
  picker.type='file';
  picker.accept='audio/*,.mp3,.m4a,.flac,.opus,.ogg,.wav';
  picker.onchange=()=>{
    const file=picker.files[0];
    if(!file)return;
    localFiles.set(t.id,file);
    start(t,tracks);
  };
  picker.click();
}
async function start(t, tracks=queue, at=null) {
  if (!t || !/^[\w-]{11}$/.test(t.id)) return;
  stopPlayback();
  const version=playRevision;
  pendingSeek=at;
  current=t;
  queue=tracks.slice();
  sampleUrl='';
  waiting=true;
  now();
  updatePlay();
  if(localFiles.has(t.id)) {
    objectURL=URL.createObjectURL(localFiles.get(t.id));
    useAudio(objectURL);
    return;
  }
  const preferred=read('format','auto');
  const webm=audio.canPlayType('audio/webm; codecs="opus"');
  const format=preferred==='auto' ? webm?'any':'mp4' : preferred;
  const params={id:t.id,check:'true'};
  if(format!=='any')params.format=format;
  playAbort=new AbortController();
  const signal=AbortSignal.any([playAbort.signal,AbortSignal.timeout(35000)]);
  let problem='站内音频暂时不可用，请稍后重试。';
  try {
    let data=await api('play',params,signal);
    for(let attempt=0;attempt<2;attempt++) {
      if(version!==playRevision)return;
      if(data.end_accessible===true)return useAudio(data.stream_url);
      problem='媒体服务器未提供完整音轨。';
      sampleUrl ||= data.preview_url;
      const blob=await wholeAudio(data,signal);
      if(version!==playRevision)return;
      if(blob) {
        objectURL=URL.createObjectURL(blob);
        return useAudio(objectURL);
      }
      if(data.end_accessible==null)return useAudio(data.stream_url);
      if(attempt || preferred!=='auto')break;
      const alt=data.format.mime_type?.startsWith('audio/webm')?'mp4':'webm';
      if((alt==='webm' && !webm) || !audio.canPlayType('audio/'+alt))break;
      data=await api('play',{...params,format:alt},signal);
    }
    unavailable(problem);
  } catch(error) {
    if(version!==playRevision)return;
    if(error.code==='PLAYBACK_VERIFICATION_REQUIRED')problem='YouTube 拒绝了本次整曲播放验证。';
    if(error.code==='PLAYBACK_VERIFICATION_PENDING')problem='YouTube 要求进一步验证，暂时无法播放整首。';
    if(error.code==='NOT_PLAYABLE')problem='YouTube 暂未授权站内播放此曲。';
    if(error.code==='RATE_LIMITED')problem='请求过于频繁，请稍后重试。';
    unavailable(problem);
  }
}
function toggle() {
  if(waiting && !audio.src){stopPlayback();updatePlay();return;}
  if(!audio.src || audio.error) start(current);
  else if(audio.paused) requestPlay();
  else audio.pause();
}
function step(delta) {
  const count=queue.length;
  if(!count) return;
  if($('#shuffle').classList.contains('on') && count>1 && delta>0) delta = 1+Math.floor(Math.random()*(count-1));
  const pos=queue.findIndex(x=>x.id===current.id);
  start(queue[(pos+delta+count)%count]);
}
function range(el,value) {
  el.value=value; el.style.setProperty('--pct',value*100/el.max+'%');
}
function duration() {
  const total=Number.isFinite(audio.duration)?audio.duration:current.duration?.seconds||0;
  return preview?Math.min(30,total||30):total;
}
function updateProgress() {
  const position=audio.currentTime;
  lyrics?.update(position);
  const clock=drawer.querySelector('.lyric-clock');
  if(clock)clock.textContent=time(position)+' / '+time(duration());
  $('#elapsed').textContent=time(position);
  $('#length').textContent=time(duration());
  range($('#seek'),duration()?Math.min(1000,position*1000/duration()):0);
}
function volume(value) {
  audio.volume=value;
  audio.muted=false;
  save('volume',value);
  updateVolume();
}
function updateVolume() {
  const level=audio.muted?0:audio.volume;
  range($('#volume'),100*level);
  $('#mute').innerHTML=icon(level?'volume':'mute');
}
function remember() {
  const i=recent.findIndex(x=>x.id===current.id);
  if(i>=0)recent.splice(i,1);
  recent.unshift(current);recent.splice(100);save('recent',recent);
  if(activeRoute==='history'){collection('最近播放',recent,'');highlight();}
}
audio.addEventListener('playing',()=>{
  waiting=false;
  updatePlay();
  remember();
});
audio.addEventListener('pause',()=>{if(audio.src)waiting=false;updatePlay();});
audio.addEventListener('waiting',()=>{waiting=!audio.paused;updatePlay();});
audio.addEventListener('timeupdate',()=>{
  updateProgress();
  if(preview && audio.currentTime>=30 && !audio.paused) {
    if(audio.loop)audio.currentTime=0;
    else {audio.pause();audio.currentTime=0;toast('试听已结束');}
  }
});
audio.addEventListener('durationchange',updateProgress);
audio.addEventListener('ended',()=>{if(!preview)step(1);});
audio.addEventListener('error',()=>{
  if(!audio.error || !audio.src)return;
  const local=objectURL && localFiles.has(current.id);
  if(local)localFiles.delete(current.id);
  if(preview)sampleUrl='';
  unavailable(local?'本地文件无法播放，请换一个音频。':'此音轨暂时无法播放。');
});
function seek(seconds) {
  if(preview && seconds>=30){toast('试听只能跳转到前 30 秒');return false;}
  if(!audio.src && !waiting){start(current,queue,seconds);return false;}
  if(!audio.readyState){pendingSeek=seconds;return false;}
  audio.currentTime=Math.max(0,Math.min(seconds,duration()||seconds));
  updateProgress();
}
audio.addEventListener('loadedmetadata',()=>{
  if(pendingSeek!=null) {const at=pendingSeek;pendingSeek=null;seek(at);}
});
audio.addEventListener('seeked',updateProgress);
$('#seek').oninput=e=>seek(duration()*e.target.value/1000);
$('#volume').oninput=e=>volume(e.target.value/100);
if ('mediaSession' in navigator) {
  navigator.mediaSession.setActionHandler('play',()=>{if(!playing())toggle();});
  navigator.mediaSession.setActionHandler('pause',()=>{if(playing())toggle();});
  navigator.mediaSession.setActionHandler('previoustrack',()=>step(-1));
  navigator.mediaSession.setActionHandler('nexttrack',()=>step(1));
}
const lyricCache=new Map();
async function showDrawer(mode) {
  lyrics?.dispose();
  lyrics=null;
  drawer.classList.toggle('lyric-panel',mode==='lyrics');
  drawerMode=mode;
  drawer.hidden=!mode;
  $('#lyrics').classList.toggle('on',mode==='lyrics');
  if(!mode)return;
  const title = mode==='queue' ? '播放队列 · '+queue.length : '歌词';
  drawer.innerHTML = heading(title,button('closeDrawer','关闭','close'));
  drawer.scrollTop=0;
  if(mode==='queue') {
    drawer.insertAdjacentHTML('beforeend',rows(queue));
    highlight();
    return;
  }
  const track=current;
  drawer.insertAdjacentHTML('beforeend',`<div class="lyric-head">${art(track,'lyrics-art')}${byline(track)}
    <div class="lyric-clock"></div></div>
    <div class="lyric-meta"><span class="lyric-info cut">正在匹配歌词…</span>
    <button data-do="follow" hidden>回到当前句</button></div>
    <div class="verse" tabindex="0">${icon('spin')}</div>`);
  updateProgress();
  const verse=drawer.querySelector('.verse');
  try {
    const params={id:track.id};
    if(track.title && track.artists?.[0]?.name) {
      params.title=track.title.slice(0,240);
      params.artist=track.artists[0].name.slice(0,240);
      if(track.album?.name)params.album=track.album.name.slice(0,240);
      if(track.duration?.seconds>0)params.duration=track.duration.seconds;
    }
    if(!lyricCache.has(track.id)){
      if(lyricCache.size>=40)lyricCache.delete(lyricCache.keys().next().value);
      lyricCache.set(track.id,api('getLyrics',params));
    }
    const data=await lyricCache.get(track.id);
    if(!verse.isConnected || drawer.hidden || current.id!==track.id)return;
    lyrics=lyricView(drawer,data,{seek,time,position:()=>audio.currentTime,duration:track.duration?.seconds||duration()});
  } catch(error) {
    lyricCache.delete(track.id);
    if(!verse.isConnected)return;
    drawer.querySelector('.lyric-info').textContent='';
    verse.textContent=error.message;
  }
}
function dialog(title,body) {
  modal.innerHTML=heading(title,button('close','关闭','close'))+body;
  if(!modal.open)modal.showModal();
}
function create(t) {
  dialog('新建歌单','<form><input placeholder="输入歌单名称" maxlength="40" required autofocus><div class="sub">仅保存在此浏览器中</div><button class="primary">创建</button></form>');
  modal.querySelector('form').onsubmit=e=>{
    e.preventDefault();
    const title=modal.querySelector('input').value.trim();
    if(!title)return;
    lists.push({title,tracks:t?[t]:[]}); save('lists',lists);
    modal.close();sidebar();toast('已创建歌单');
  };
}
function settings() {
  dialog('播放设置',`<form><label>站内音频格式<select name="format"><option value="auto">自动选择</option><option value="mp4">M4A / AAC</option><option value="webm">WebM / Opus</option></select></label>
    <p class="sub">自动模式会尝试可用的站内音频格式。你也可以从歌曲菜单选择本地音频，文件只在当前页面播放，不会上传。</p>
    <button class="primary">保存</button></form>`);
  const form=modal.querySelector('form');
  form.elements.format.value=read('format','auto');
  form.onsubmit=e=>{
    e.preventDefault();
    save('format',form.elements.format.value);
    modal.close();
  };
}
function choice(action,label,symbol,attr='') {
  return `<button class="choice" data-do="${action}" ${attr}>${icon(symbol)}<span class="cut">${esc(label)}</span></button>`;
}
function options(t,tracks) {
  selected=t;
  selectedTracks=tracks;
  const canRemove=activeRoute==='list';
  dialog(t.title,choice('attachSelected','选择本地音频','headphone')+
    (localFiles.has(t.id)?choice('forget','移除本地音频','close'):'')+
    `<a class="choice" href="https://music.youtube.com/watch?v=${encodeURIComponent(t.id)}" target="_blank" rel="noreferrer">${icon('arrow')}在 YouTube Music 打开</a>`+choice('enqueue','下一首播放','next')+choice('saveTo','添加到歌单','plus')+
    (canRemove ? choice('remove','从歌单移除','close') : '') +
    (t.artists?.[0]?.id?.startsWith('UC') ? choice('artist',t.artists[0].name,'headphone') : '') +
    (t.album?.id?.startsWith('MPR') ? choice('album',t.album.name,'compass') : ''));
}
function like(t) {
  const i=likes.findIndex(x=>x.id===t.id);
  if(i<0)likes.unshift(t);
  else likes.splice(i,1);
  save('likes',likes);
  document.querySelectorAll('[data-do=like]').forEach(el=>{if(el.dataset.id===t.id)el.outerHTML=favorite(t);});
  if(activeRoute==='likes') {collection('我喜欢的',likes,'点击歌曲旁的爱心收藏歌曲。');highlight();}
}
function theme(light) {
  document.documentElement.classList.toggle('light',light);
  $('#theme').innerHTML=icon(light?'moon':'sun');
  save('light',light);
}
function search(q) {
  if(!q.trim())return;
  query.blur();
  suggestions.hidden = true;
  const hash='#search/'+encodeURIComponent(q.trim())+'/song';
  if(location.hash===hash)route();
  else location.hash=hash;
}
$('#search').onsubmit=e=>{e.preventDefault();search(query.value);};
query.oninput=()=>{
  const q=query.value.trim(), rev=++suggestionRevision;
  clearTimeout(inputTimer);
  suggestions.hidden=true;
  if(!q)return;
  inputTimer=setTimeout(async()=>{
    try {
      const {suggestions:list}=await api('getSearchSuggestions',{q});
      if(rev!==suggestionRevision||!list.length||document.activeElement!==query)return;
      suggestions.innerHTML=list.slice(0,6).map(s=>choice('suggest',s,'search')).join('');
      suggestions.hidden=false;
    } catch { /* Search still works without autocomplete. */ }
  },300);
};
function menu(open) {
  $('#sidebar').classList.toggle('open',open);$('#shade').hidden=!open;
}
document.addEventListener('click',e=>{
  const el=e.target;
  if(!el.closest('#search')) {suggestions.hidden=true;++suggestionRevision;}
  if(el.closest('nav a, .logo, #shade, .side-bottom'))menu(false);
  if(!el.closest('#drawer, #player, dialog, #notice')&&drawerMode)showDrawer();
  const b=el.closest('[data-do]');
  const row=el.closest('.song');
  const tracks=el.closest('#drawer')?queue:results;
  const t=row?tracks[+row.dataset.row]:current;
  if(!b) {
    if(row) {
      if(t.id===current.id && audio.src && !audio.error) {queue=tracks.slice();toggle();}
      else start(t,tracks);
    }
    return;
  }
  const i=+b.dataset.i;
  switch(b.dataset.do) {
    case 'menu': menu(true);break;
    case 'back':history.back();break;
    case 'forward':history.forward();break;
    case 'theme':theme(!document.documentElement.classList.contains('light'));break;
    case 'settings':settings();break;
    case 'retry':route();break;
    case 'suggest':search(b.textContent);break;
    case 'load':loadMore(b);break;
    case 'left':case 'right': {
      const rail=$('.rail');
      rail.scrollBy({left:rail.clientWidth*.91*(b.dataset.do==='left'?-1:1),behavior:'smooth'});
      break;
    }
    case 'slide':slide=i;hero();break;
    case 'mixOpen':location.hash='mix/'+slide;break;
    case 'mixPlay':start(mixes[slide].tracks[0],mixes[slide].tracks);break;
    case 'all':start(results[0],results);break;
    case 'dismiss':$('#notice').hidden=true;break;
    case 'attach':chooseFile(current,queue);break;
    case 'attachSelected':modal.close();chooseFile(selected,selectedTracks);break;
    case 'forget':
      localFiles.delete(selected.id);
      if(current.id===selected.id && objectURL){stopPlayback();now();updatePlay();}
      modal.close();break;
    case 'sample':if(sampleUrl)useAudio(sampleUrl,true);break;
    case 'toggle':toggle();break;
    case 'prev':step(-1);break;
    case 'next':step(1);break;
    case 'shuffle':toast(b.classList.toggle('on')?'随机播放':'顺序播放');break;
    case 'repeat':audio.loop=b.classList.toggle('on');toast(audio.loop?'单曲循环':'列表循环');break;
    case 'mute':if(!audio.volume)volume(.75);else audio.muted=!audio.muted;updateVolume();break;
    case 'drawer':showDrawer(drawerMode==='queue'?null:'queue');break;
    case 'lyrics':showDrawer(drawerMode==='lyrics'?null:'lyrics');break;
    case 'closeDrawer':showDrawer();break;
    case 'more':options(t,tracks);break;
    case 'like':like(t);break;
    case 'enqueue': {
      if(selected.id!==current.id){
        queue=queue.filter(x=>x.id!==selected.id);
        queue.splice(queue.findIndex(x=>x.id===current.id)+1,0,selected);
        if(activeRoute==='queue')route();
        toast('已设为下一首');
      } else toast('已在当前播放位置');
      modal.close();break;
    }
    case 'artist':location.hash='artist/'+encodeURIComponent(selected.artists[0].id);modal.close();break;
    case 'album':location.hash='album/'+encodeURIComponent(selected.album.id);modal.close();break;
    case 'close':modal.close();break;
    case 'create':create();break;
    case 'createWith':create(selected);break;
    case 'saveTo':dialog('添加到歌单',choice('createWith','新建歌单','plus')+lists.map((m,i)=>choice('add',m.title,'queue',`data-i="${i}"`)).join(''));break;
    case 'add': {
      const target=lists[i].tracks;
      if(!target.some(x=>x.id===selected.id))target.push(selected);
      save('lists',lists);sidebar();modal.close();toast('已添加到歌单');
      if(location.hash==='#list/'+i)route();
      break;
    }
    case 'remove': {
      const m=lists[+location.hash.split('/')[1]];
      m.tracks=m.tracks.filter(x=>x.id!==selected.id);
      save('lists',lists);route();break;
    }
  }
});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'){closeOverlays();return;}
  if(modal.open||e.target.closest('input,select,textarea'))return;
  if(e.key==='/'){e.preventDefault();query.focus();}
  if(e.code==='Space'&&!e.target.closest('button,a')){e.preventDefault();toggle();}
});
document.querySelectorAll('[data-icon]').forEach(el=>el.innerHTML=icon(el.dataset.icon));
theme(read('light',false));
volume(read('volume',.75));
accountPanel({dialog,toast,stop(){
  stopPlayback();sampleUrl='';updatePlay();now();
}});
window.addEventListener('hashchange',route);
now();
route();

