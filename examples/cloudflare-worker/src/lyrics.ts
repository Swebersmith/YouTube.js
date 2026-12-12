import {sify,tify} from 'chinese-conv';
import {readBody} from './http';

interface Match {
  trackName: string;
  artistName: string;
  albumName: string;
  duration: number;
  syncedLyrics?: string;
}

function parseLrc(raw: string) {
  const offset = Number(raw.match(/\[offset:([+-]?\d+)\]/i)?.[1] || 0);
  const lines: {time:number; text:string}[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const tags = [...line.matchAll(/\[(\d{1,3}):([0-5]\d)(?:[.:](\d{1,3}))?\]/g)];
    const last = tags.at(-1);
    if (!last) continue;
    const text = line.slice(last.index! + last[0].length).trim();
    if (!text) continue;
    for (const [,min,sec,fraction] of tags) {
      const ms = (Number(min)*60 + Number(sec))*1000 + Number((fraction||'').padEnd(3,'0')) - offset;
      if (!Number.isFinite(ms) || ms > 86400000 || lines.length >= 2000) return [];
      lines.push({time: Math.max(0,ms)/1000,text});
    }
  }
  const sorted = lines.sort((a,b)=>a.time-b.time);
  const merged: typeof lines = [];
  for (const line of sorted) {
    const prev = merged.at(-1);
    if (prev && prev.time === line.time) {
      if (prev.text !== line.text) prev.text += '\n'+line.text;
    } else merged.push(line);
  }
  return merged;
}

const normalize = (s:string) => s.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}]/gu,'');

// Public metadata only. Neither the session nor the Music video ID is sent to LRCLIB.
type Metadata = {title:string; artist:string; album?:string; duration?:number};
export async function timedLyrics(input:Metadata, signal:AbortSignal) {
  const budget = AbortSignal.any([signal,AbortSignal.timeout(5600)]);
  const result = await lookup(input,budget);
  if (result) return result;
  for (const convert of [tify,sify]) {
    const title = convert(input.title);
    const artist = convert(input.artist);
    if (title!==input.title || artist!==input.artist) {
      return lookup({...input,title,artist,album:input.album && convert(input.album)},budget);
    }
  }
}

async function lookup(input:Metadata, signal:AbortSignal) {
  const url = new URL('https://lrclib.net/api/search');
  url.searchParams.set('track_name',input.title);
  url.searchParams.set('artist_name',input.artist);
  const res = await fetch(url, {
    headers:{'User-Agent':'Shengyu/1.0 (https://github.com/Swebersmith/YouTube.js)',Accept:'application/json'},
    signal:AbortSignal.any([signal, AbortSignal.timeout(4500)]), redirect:'manual'
  });
  if (!res.ok) {await res.body?.cancel();return;}
  const list:Match[] = JSON.parse(await readBody(res.body,2*1024*1024,true));
  if (!Array.isArray(list)) return;
  const matches = list.filter(song => song && typeof song.syncedLyrics==='string'
    && typeof song.artistName==='string' && typeof song.trackName==='string'
    && normalize(song.trackName)===normalize(input.title) && normalize(song.artistName)===normalize(input.artist)
    && (!input.duration || Math.abs(song.duration-input.duration)<=4));
  const score = (song:Match) => (input.duration ? Math.abs(song.duration-input.duration) : 0)
    + (input.album && song.albumName===input.album ? 0 : 5);
  for (const song of matches.sort((a,b)=>score(a)-score(b))) {
    const lines = parseLrc(song.syncedLyrics!);
    if (lines.length<2 || (input.duration && lines.at(-1)!.time>input.duration+2)) continue;
    return {lyrics:lines.map(l=>l.text).join('\n'),source:'LRCLIB',lines};
  }
}
