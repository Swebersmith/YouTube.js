import {SabrStream} from 'googlevideo/sabr-stream';
import {buildSabrFormat, EnabledTrackTypes, Logger} from 'googlevideo/utils';
import {Constants, type Context, type Misc} from './youtube';
import {Failure} from './http';

Logger.getInstance().setLogLevels();

interface Source {
  id: string;
  url: string;
  config: string;
  format: Misc.Format;
}

// Use the Music player's own stream configuration and selected, non-DRM audio.
// Never forward browser credentials, follow arbitrary redirects or mint tokens.
export async function receiveAudio(ctx:Context, source:Source, mediaURL:(url:string)=>URL) {
  const {id,format,config,url}=source;
  const size=Number(format.content_length);
  if (!Number.isSafeInteger(size) || size<=0 || size>8*1024*1024 || format.drm_families?.length) {
    throw new Failure(422,'SABR_UNAVAILABLE','此音轨不支持整轨分段读取。');
  }
  const signal=AbortSignal.any([ctx.req.signal,AbortSignal.timeout(20000)]);
  let requests=0, status=0, protection=0, received=0;
  let lastSize=-1, stalled=0;
  const player=new SabrStream({
    videoId:id, serverAbrStreamingUrl:mediaURL(url).href, videoPlaybackUstreamerConfig:config,
    clientInfo:{clientName:Number(Constants.CLIENT_NAME_IDS.WEB_REMIX),clientVersion:Constants.CLIENTS.YTMUSIC.VERSION},
    formats:[buildSabrFormat(format)], poToken:ctx.session.po_token,
    fetchFunction:async (input,init)=>{
      stalled=lastSize===received ? stalled+1 : 0;
      lastSize=received;
      if (protection===3 || stalled>=3 || requests>=20) throw new Error('Playback stopped');
      requests++;
      const target=mediaURL(input instanceof Request ? input.url : String(input));
      const res=await fetch(target,{
        method:'POST',body:init?.body,headers:{'Content-Type':'application/x-protobuf',
          'Accept':'application/vnd.yt-ump','Accept-Encoding':'identity'},
        redirect:'manual',signal:init?.signal ? AbortSignal.any([signal,init.signal]) : signal
      });
      status=res.status;
      return res;
    }
  });
  const cancel=()=>{void player.abort().catch(()=>{});};
  player.on('streamProtectionStatusUpdate',event=>{
    protection=event.status??0;
    if (protection===3) cancel();
  });
  signal.addEventListener('abort',cancel,{once:true});
  try {
    const {audioStream}=player.start({audioFormat:format.itag,enabledTrackTypes:EnabledTrackTypes.AUDIO_ONLY,
      isPostLiveDvr:false,maxRetries:0,stallDetectionMs:8000});
    const reader=audioStream.getReader();
    const bytes=new Uint8Array(size);
    for (;;) {
      const {value,done}=await reader.read();
      if (done) break;
      const chunk=new Uint8Array(value.buffer,value.byteOffset,value.byteLength);
      if (received+chunk.length>size)throw new Error('Invalid segment size');
      bytes.set(chunk,received);
      received+=chunk.length;
    }
    if (received!==size || player.isErrored || player.isAborted || protection===3) throw new Error('Incomplete');
    return new Response(bytes,{headers:{'Content-Type':format.mime_type,'Accept-Ranges':'none','X-Audio-Mode':'sabr'}});
  } catch {
    if (!player.isAborted && !player.isErrored) cancel();
    const details={status,received,size,requests};
    if (protection===3) throw new Failure(422,'PLAYBACK_VERIFICATION_REQUIRED','YouTube 未通过本次播放验证。',details);
    if (protection===2) throw new Failure(422,'PLAYBACK_VERIFICATION_PENDING','YouTube 要求进一步验证播放请求。',details);
    throw new Failure(502,'SABR_INCOMPLETE','未收到完整分段音频。',details);
  } finally {
    signal.removeEventListener('abort',cancel);
  }
}
