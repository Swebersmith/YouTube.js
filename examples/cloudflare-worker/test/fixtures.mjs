export const id = 'abcdefghijk';
const run = (text, browseId) => ({ text, navigationEndpoint: { browseEndpoint: { browseId } } });
const column = (...runs) => ({ musicResponsiveListItemFlexColumnRenderer: { text: { runs } } });
const song = { musicResponsiveListItemRenderer: {
  playlistItemData: { videoId: id },
  flexColumns: [
    column({ text: 'Night train', navigationEndpoint: { watchEndpoint: { videoId: id,
      watchEndpointMusicSupportedConfigs: { watchEndpointMusicConfig: { musicVideoType: 'MUSIC_VIDEO_TYPE_ATV' } } } } }),
    column(run('Quartet', 'UC_TEST'), run('Live', 'MPRE_TEST'), { text: '3:21' })
  ]
} };
const cursor = continuation => [{ nextContinuationData: { continuation } }];
const section = { musicShelfRenderer: { title: { simpleText: '歌曲' }, contents: [song], continuations: cursor('more+results='),
  bottomEndpoint: { browseEndpoint: { browseId: 'VL_ALL' } } } };
const carousel = { musicCarouselShelfRenderer: { contents: [song] } };
const list = (...contents) => ({ sectionListRenderer: { contents, continuations: cursor('home-page') } });
const tabs = (...sections) => ({ tabs: [{ tabRenderer: { selected: true, content: list(...sections) } }] });
const search = { contents: { tabbedSearchResultsRenderer: tabs(section) } };
const continuation = { continuationContents: { musicShelfContinuation: { contents: [song] } } };
const playlist = { contents: list({ musicPlaylistShelfRenderer: { playlistId: 'PL_TEST', contents: [song], continuations: cursor('tracks-page') } }) };
const panelSong = { playlistPanelVideoRenderer: { videoId: id, title: { simpleText: 'Night train' }, lengthText: { simpleText: '3:21' } } };
const tab = (title, pageType) => ({ tabRenderer: { title, endpoint: { browseEndpoint: {
  browseId: title, browseEndpointContextSupportedConfigs: { browseEndpointContextMusicConfig: { pageType } }
} } } });
const queue = { tabRenderer: { title: 'Up next', content: { musicQueueRenderer: { content: {
  playlistPanelRenderer: { playlistId: 'RD_TEST', contents: [panelSong], continuations: cursor('queue-page') }
} } } } };
const next = { contents: { watchNextTabbedResultsRenderer: {
  tabs: [queue, tab('Lyrics','MUSIC_PAGE_TYPE_TRACK_LYRICS'),tab('Related','MUSIC_PAGE_TYPE_TRACK_RELATED')]
} } };
const url = 'https://test.googlevideo.com/videoplayback?expire=123';
const format = { itag: 18, url, mimeType: 'video/mp4', audioQuality: 'AUDIO_QUALITY_MEDIUM', qualityLabel: '360p',
  width: 640, height: 360, contentLength: '9', bitrate: 990000 };
const audio = { itag: 140, url, mimeType: 'audio/mp4; codecs="mp4a.40.2"', audioQuality: 'AUDIO_QUALITY_MEDIUM', bitrate: 128000,
  audioSampleRate: '44100', audioChannels: 2, approxDurationMs: '201000', initRange: { start: '0', end: '1' },
  indexRange: { start: '2', end: '3' }, contentLength: '9' };
const player = { videoDetails: { videoId: id, title: 'Night train', author: 'Quartet', lengthSeconds: '201' },
  streamingData: { expiresInSeconds: '3600', formats: [format], adaptiveFormats: [audio] },
  playbackTracking: { videostatsPlaybackUrl: { baseUrl: 'https://s.youtube.com/api/stats/playback' },
    videostatsWatchtimeUrl: { baseUrl: 'https://s.youtube.com/api/stats/watchtime' } },
  playabilityStatus: { status: 'OK', playableInEmbed: true } };

// Minimal extractor fixture for the repository's nsig and timestamp AST matchers.
const script = `(function(g){
  var ts = function(){return {signatureTimestamp:12345}};
  var adapt = function(url, key = "", sig = "") {
    var local = {Address:function(){
      this.set = function(){};
      this.get = function(name){return name === 'n' ? 'changed' : sig.split('').reverse().join('')};
    }};
    url = new local.Address(url);
    url.set("alr", "yes");
    return url;
  };
})({});`;

export function upstream(calls) {
  return async req => {
    const target = new URL(req.url);
    const body = req.headers.get('content-type') === 'application/json' ? await req.json() : null;
    calls.push({ url: target, body, headers: req.headers, method: req.method });
    if (target.hostname.endsWith('.googlevideo.com')) {
      if (target.pathname === '/moved') return Response.redirect('https://edge.googlevideo.com/videoplayback');
      if (target.pathname === '/bad') return Response.redirect('https://example.net/file');
      if (target.searchParams.has('range')) {
        const [start, end] = target.searchParams.get('range').split('-').map(Number);
        if (target.searchParams.has('limited') && start > 600000) return new Response(null, {status:403});
        const bytes = target.searchParams.get('long') ? new Uint8Array(end-start+1).fill(start ? 2 : 1)
          : '012345678'.slice(start,end+1);
        return new Response(bytes, { headers: { 'content-type': 'audio/mp4', 'set-cookie': 'never=forward' } });
      }
      if (req.headers.get('range') === 'bytes=9-') return new Response(null, { status: 416, headers: { 'content-range': 'bytes */9' } });
      if (req.headers.get('range') === 'bytes=0-1023') {
        return new Response('012345678', { status: 206, headers: { 'content-type': 'audio/mp4', 'content-range': 'bytes 0-8/9' } });
      }
      const partial = !!req.headers.get('range');
      const headers = { 'content-type': 'audio/mp4', 'accept-ranges': 'bytes', 'set-cookie': 'never=forward' };
      if (partial) headers['content-range'] = 'bytes 2-4/9';
      return new Response(req.method === 'HEAD' ? null : partial ? '234' : '012345678', { status: partial ? 206 : 200, headers });
    }
    if (target.pathname === '/iframe_api') return new Response('player\\/abc12345\\/');
    if (target.pathname.endsWith('base.js')) return new Response(script);
    if (target.pathname.endsWith('/search')) {
      if (body?.query === 'blocked') return new Response('private details', { status: 403 });
      return Response.json(body.continuation ? continuation : search);
    }
    if (target.pathname.endsWith('/music/get_search_suggestions')) {
      return Response.json({ contents: [{ searchSuggestionsSectionRenderer: { contents: [
        { searchSuggestionRenderer: { suggestion: { simpleText: 'piano' } } }, song
      ] } }] });
    }
    if (target.pathname.endsWith('/next')) {
      if (body.continuation) return Response.json({ continuationContents: { playlistPanelContinuation: { contents: [panelSong] } } });
      return Response.json(body.videoId === 'nolyrics123' ? {} : next);
    }
    if (target.pathname.endsWith('/browse')) {
      if (body.continuation === 'tracks-page') return Response.json({ onResponseReceivedActions: [
        { appendContinuationItemsAction: { continuationItems: [song] } }
      ] });
      if (body.continuation === 'home-page') return Response.json({ continuationContents: { sectionListContinuation: { contents: [carousel] } } });
      if (body.continuation) return Response.json(continuation);
      if (body.browseId === 'Lyrics') return Response.json({ contents: list({
        musicDescriptionShelfRenderer: { description: { simpleText: 'fixture line' }, footer: { simpleText: 'fixture source' } }
      }) });
      if (body.browseId === 'Related') return Response.json({ contents: list(carousel) });
      if (body.browseId?.startsWith('VL')) return Response.json(playlist);
      if (['FEmusic_home','FEmusic_explore','FEmusic_listening_review'].includes(body.browseId)) {
        return Response.json({ contents: { singleColumnBrowseResultsRenderer: tabs(carousel) } });
      }
      return Response.json({ contents: list(section) });
    }
    if (target.pathname.endsWith('/player')) {
      const result = structuredClone(player);
      const f = result.streamingData.adaptiveFormats[0];
      if (body.videoId === 'limited1234') {
        f.url += '&long=1&limited=1';
        f.contentLength = '3456789';
      }
      if (body.videoId === 'longsong123') {
        f.url += '&long=1';
        f.contentLength = String(1024 * 1024 + 13);
      }
      if (body.videoId === 'onlysabr123') {
        delete f.url;
        result.streamingData.serverAbrStreamingUrl = 'https://test.googlevideo.com/sabr';
      }
      if (body.videoId === 'noaccess123') return Response.json({ playabilityStatus: { status: 'LOGIN_REQUIRED' } });
      if (body.videoId === 'badmedia123') f.url = 'https://example.net/secret';
      if (body.videoId === 'movedabc123') f.url = 'https://test.googlevideo.com/moved';
      if (body.videoId === 'redirect123') f.url = 'https://test.googlevideo.com/bad';
      if (body.videoId === 'decipher123') {
        delete f.url;
        f.signatureCipher = new URLSearchParams({ url: url + '&n=abc', sp: 'sig', s: 'abcd' }).toString();
      }
      return Response.json(result);
    }
    return Response.json({});
  };
}
