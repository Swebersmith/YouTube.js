import { timedLyrics } from './lyrics';
import { z } from 'zod';
import { Failure, type Access } from './http';
import { type Context, YTNodes as N } from './youtube';
import { dash, formats, play, selection, stream, trackId } from './media';
import { cover, coverInput } from './cover';
import { items, more } from './results';

interface Operation {
  summary: string;
  access: Access;
  methods: string[];
  schema: z.ZodType;
  run: (ctx: Context, args: unknown) => unknown;
}

export const operations = new Map<string, Operation>();
const obj = z.strictObject;
const id = z.string().trim().regex(/^[\w-]{1,256}$/);
const byTrack = obj({ id: trackId });
const q = z.string().trim().min(1).max(500);
const continuation = z.string().min(1).max(32768).optional();
const bool = z.union([z.boolean(), z.enum(['true','false'])]).transform(v => v === true || v === 'true');

function route<T extends z.ZodType>(name: string, summary: string, schema: T,
  run: (ctx: Context, input: z.output<T>) => unknown, access: Access = 'read') {
  const methods = access === 'history' ? ['POST'] : ['GET', 'POST'];
  if (name === 'stream' || name === 'download') methods.push('HEAD');
  operations.set(name, { summary, access, schema, methods, run(ctx, input) {
    return run(ctx, schema.parse(input));
  } });
}

route('search', '音乐搜索。提供 q 或上一页的 continuation', obj({
  q: q.optional(), type: z.enum(['all','song','video','album','playlist','artist']).optional(),
  filter: q.optional(), shelf: z.coerce.number().int().min(0).max(100).optional(), continuation
}).refine(p => p.continuation ? !p.q && !p.type && !p.filter && p.shelf === undefined : !!p.q,
  '首屏传 q，翻页仅传 continuation。'), async (ctx, p) => {
  if (p.continuation) return more(ctx, '/search', p.continuation);
  let result = await ctx.music.search(p.q!, { type: p.type ?? 'all' });
  if (p.filter) result = await result.applyFilter(p.filter);
  if (p.shelf !== undefined) {
    const shelf = result.contents?.[p.shelf];
    if (!(shelf instanceof N.MusicShelf) || !shelf.endpoint) throw new Failure(422, 'NO_MORE', '该分区没有更多结果。');
    return result.getMore(shelf);
  }
  return result;
});
route('getSearchSuggestions', '搜索建议与匹配的音乐条目', obj({ q }), async ({ music }, p) => {
  const sections = await music.getSearchSuggestions(p.q);
  const rows = sections.flatMap(s => s.contents);
  return { suggestions: rows.filter(r => r instanceof N.SearchSuggestion).map(r => r.suggestion.text), items: items(rows), sections };
});
route('getInfo', '歌曲详情、可用分区和播放状态', obj({ id: trackId, playlist_id: id.optional() }), ({ music }, p) =>
  music.getInfo(p.playlist_id ? new N.NavigationEndpoint({ watchEndpoint: { videoId: p.id, playlistId: p.playlist_id } }) : p.id));
route('getTab', '按名称或页面类型获取歌曲分区', obj({ id: trackId, tab: q }), async ({ music }, p) =>
  (await music.getInfo(p.id)).getTab(p.tab));
const lyricName = z.string().trim().min(1).max(240).optional();
route('getLyrics', '传入歌名和歌手优先获取逐句歌词，time 单位为秒', byTrack.extend({
  title:lyricName, artist:lyricName, album:lyricName,
  duration:z.coerce.number().positive().max(86400).optional()
}), async ({ music, req }, p) => {
  if (p.title && p.artist) {
    const timed = await timedLyrics({...p,title:p.title,artist:p.artist},req.signal).catch(()=>undefined);
    if (timed) return timed;
  }
  const result = await music.getLyrics(p.id).catch(error => {
    if (error instanceof Error && (error.message.includes('target tab') || ('info' in error && error.info === p.id))) return;
    throw error;
  });
  if (!result?.description.text) throw new Failure(404, 'NO_LYRICS', '这首歌暂无歌词。');
  return { lyrics: result.description.text, source: result.footer.text ?? null };
});
route('getRelated', '相似歌曲与关联内容', byTrack, ({ music }, p) => music.getRelated(p.id));
route('getUpNext', '播放队列、自动电台与翻页', obj({
  id: trackId, automix: bool.optional(), continuation, playlist_id: id.optional()
}), (ctx, p) => p.continuation ? more(ctx, '/next', p.continuation, p) : ctx.music.getUpNext(p.id, p.automix));

route('getHomeFeed', '音乐首页、分类筛选与翻页', obj({ filter: q.optional(), continuation }), async (ctx, p) => {
  if (p.continuation) return more(ctx, '/browse', p.continuation);
  const feed = await ctx.music.getHomeFeed();
  return p.filter ? feed.applyFilter(p.filter) : feed;
});
route('getExplore', '音乐探索', obj({}), ({ music }) => music.getExplore());
route('getArtist', '歌手详情与全部歌曲', obj({
  id: id.regex(/^(UC|FEmusic_library_privately_owned_artist)/), songs: bool.optional()
}), async ({ music, session }, p) => {
  const artist = await music.getArtist(p.id);
  if (!p.songs) return artist;
  // getAllSongs() searches for an English title. Use the shelf endpoint for localized pages.
  const shelf = artist.sections.find(s => s instanceof N.MusicShelf && s.endpoint);
  if (!(shelf instanceof N.MusicShelf) || !shelf.endpoint) throw new Failure(404, 'NO_SONGS', '歌手未提供完整曲目列表。');
  if (shelf.title.text === 'Top songs') return artist.getAllSongs();
  const page = await shelf.endpoint.call(session.actions, { client: 'YTMUSIC', parse: true });
  return page.contents_memo?.getType(N.MusicPlaylistShelf)[0];
});
route('getAlbum', '专辑与曲目', obj({ id: id.regex(/^(MPR|FEmusic_library_privately_owned_release)/) }),
  ({ music }, p) => music.getAlbum(p.id));
route('getPlaylist', '歌单、关联歌单、歌曲建议与翻页', obj({
  id: id.optional(), view: z.enum(['tracks','related','suggestions']).optional(), continuation
}).refine(p => p.continuation ? !p.view : !!p.id, '请提供歌单 id 或 continuation。'), async (ctx, p) => {
  if (p.continuation) return more(ctx, '/browse', p.continuation);
  const playlist = await ctx.music.getPlaylist(p.id!);
  if (p.view === 'related') return playlist.getRelated();
  if (p.view === 'suggestions') {
    const contents = await playlist.getSuggestions();
    return { contents, items: items(contents) };
  }
  return playlist;
});
route('getLibrary', '个人音乐库、筛选、排序与翻页', obj({ filter: q.optional(), sort: q.optional(), continuation }), async (ctx, p) => {
  if (p.continuation) return more(ctx, '/browse', p.continuation);
  let library = await ctx.music.getLibrary();
  if (p.filter) library = await library.applyFilter(p.filter);
  if (p.sort) library = await library.applySort(p.sort);
  return library;
}, 'account');
route('getRecap', '个人音乐回顾与回顾歌单', obj({ playlist: bool.optional() }), async ({ music }, p) => {
  const recap = await music.getRecap();
  return p.playlist ? recap.getPlaylist() : recap;
}, 'account');

route('cover', '同域加载音乐封面', coverInput, (_, p) => cover(p));
route('formats', '列出可用的独立音轨', byTrack, formats);
route('play', '按音质、格式或 itag 解析播放地址及可选的尾段检查', selection.extend({check: bool.optional()}), play);
route('stream', '音频分段播放，whole=true 时请求完整音轨，不带 Range', selection.extend({preview: bool.optional(), public: bool.optional(), whole: bool.optional()}), (ctx, {preview,public:_public,whole,...p}) => stream(ctx, p, false, preview, whole));
route('download', '以附件形式返回选定的音轨', selection, (ctx, p) => stream(ctx, p, true));
route('dash', '音频 DASH 清单', byTrack, dash);

route('addToWatchHistory', '将歌曲加入播放历史', byTrack, async ({ music }, p) => {
  const result = await (await music.getInfo(p.id)).addToWatchHistory();
  await result.body?.cancel();
  return { success: result.ok };
}, 'history');
route('updateWatchTime', '更新歌曲播放位置（秒）', obj({ id: trackId, seconds: z.number().nonnegative() }), async ({ music }, p) => {
  const result = await (await music.getInfo(p.id)).updateWatchTime(p.seconds);
  await result.body?.cancel();
  return { success: result.ok };
}, 'history');
