import { Actions, Helpers, Session, YTMusic, YTNodes as N, type Context } from './youtube';
import { Failure } from './http';

type Node = Helpers.YTNode;

function item(node: Node) {
  const row = node instanceof N.PlaylistPanelVideoWrapper ? node.primary : node;
  if (row instanceof N.PlaylistPanelVideo) {
    return {
      type: 'song', id: row.video_id, title: row.title.text, thumbnail: row.thumbnail[0]?.url,
      artists: row.artists?.map(a => ({ id: a.channel_id, name: a.name })) ?? [{ name: row.author }],
      album: row.album && { id: row.album.id, name: row.album.name }, duration: row.duration
    };
  }
  if (row instanceof N.MusicCardShelf || row instanceof N.MusicMultiRowListItem) {
    const payload = row.on_tap.payload;
    return { type: payload?.videoId ? 'song' : 'card', id: payload?.videoId || payload?.browseId,
      title: row.title.text, subtitle: row.subtitle.text, thumbnail: row.thumbnail?.contents[0]?.url };
  }
  if (!(row instanceof N.MusicResponsiveListItem || row instanceof N.MusicTwoRowItem)) return;
  const list = row instanceof N.MusicResponsiveListItem ? row : undefined;
  const people = row.artists ?? list?.authors ?? (row.author ? [row.author] : []);
  const id = row.id || row.endpoint?.payload?.videoId || row.endpoint?.payload?.browseId
    || list?.flex_columns[0]?.title.endpoint?.payload?.videoId;
  return {
    type: row.item_type, id,
    title: typeof row.title === 'string' ? row.title : row.title?.text ?? list?.name,
    subtitle: row.subtitle?.text ?? list?.flex_columns[1]?.title.text,
    artists: people.map(a => ({ id: a.channel_id, name: a.name })),
    album: list?.album && { id: list.album.id, name: list.album.name },
    thumbnail: (row instanceof N.MusicTwoRowItem ? row.thumbnail : row.thumbnails)[0]?.url,
    duration: list?.duration, year: row.year
  };
}

export function items(nodes?: readonly Node[] | null) {
  return (nodes ?? []).flatMap(node => {
    if (node instanceof N.MusicShelf || node instanceof N.MusicCarouselShelf || node instanceof N.MusicPlaylistShelf) {
      return node.contents.map(item);
    }
    if (node instanceof N.Grid) return node.items.map(item);
    if (node instanceof N.MusicCardShelf) return [item(node), ...(node.contents ?? []).map(item)];
    return [item(node)];
  }).filter(Boolean);
}

function next(nodes?: readonly Node[] | null) {
  for (const node of nodes ?? []) {
    if (node instanceof N.ContinuationItem && node.endpoint.payload?.token) return node.endpoint.payload.token as string;
    if ('continuation' in node && typeof node.continuation === 'string' && node.continuation) return node.continuation;
  }
  return null;
}

// Continuation tokens let callers resume a page across independent Worker requests.
export async function more(ctx: Context, path: '/search' | '/browse' | '/next', continuation: string,
  track?: { id: string; playlist_id?: string }) {
  const page = await ctx.session.actions.execute(path, {
    client: 'YTMUSIC', parse: true, continuation,
    ...(track && { videoId: track.id, playlistId: track.playlist_id })
  });
  const action = 'on_response_received_actions' in page
    ? page.on_response_received_actions?.firstOfType(N.AppendContinuationItemsAction) : undefined;
  const block = page.continuation_contents;
  const contents = block && 'contents' in block ? block.contents : action?.contents;
  if (!contents) throw new Failure(422, 'INVALID_CONTINUATION', '分页令牌已失效或未返回结果。');
  const token = block && 'continuation' in block && typeof block.continuation === 'string' ? block.continuation : null;
  return { contents, items: items(contents), continuation: token || next(contents) };
}

export function serialize(value: unknown) {
  if (value instanceof YTMusic.Search) return {
    ...value, filters: value.filters, items: items(value.contents), continuation: next(value.contents),
    message: value.message, did_you_mean: value.did_you_mean, showing_results_for: value.showing_results_for
  };
  if (value instanceof YTMusic.HomeFeed) {
    const sections = value.page.contents_memo?.getType(N.SectionList);
    return { ...value, items: items(value.sections), filters: value.filters, continuation: next(sections) };
  }
  if (value instanceof YTMusic.Library) {
    const memo = value.page.contents_memo;
    return {
      ...value, items: items(value.contents), continuation: next(value.contents),
      filters: memo?.getType(N.ChipCloud)[0]?.chips.map(c => c.text) || [],
      sort_options: memo?.getType(N.MusicMultiSelectMenuItem).map(i => i.title) || []
    };
  }
  if (value instanceof YTMusic.Playlist) {
    const shelf = value.page.contents_memo?.getType(N.MusicPlaylistShelf)[0];
    return { ...value, items: items(value.contents), continuation: shelf?.continuation || next(value.contents) };
  }
  if (value instanceof YTMusic.Album || value instanceof N.PlaylistPanel || value instanceof N.SectionList ||
      value instanceof N.MusicCarouselShelf || value instanceof N.MusicPlaylistShelf) {
    const cursor = 'continuation' in value && value.continuation;
    return { ...value, items: items(value.contents), continuation: cursor || next(value.contents) };
  }
  if (value instanceof YTMusic.Artist || value instanceof YTMusic.Explore || value instanceof YTMusic.Recap) {
    return { ...value, items: items(value.sections) };
  }
  if (value instanceof YTMusic.TrackInfo) return { ...value, available_tabs: value.available_tabs };
  return value ?? null;
}

export function json(value: unknown, status = 200) {
  const body = JSON.stringify(value, (_, item) => {
    if (item instanceof Actions || item instanceof Session || item instanceof Helpers.Memo) return undefined;
    if (typeof item === 'bigint') return String(item);
    return item;
  });
  return new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
}
