// An unsupported suffix request is not evidence of a preview. Verify a full
// response before handing it to <audio>, which will then seek within the Blob.
export async function wholeAudio(track,signal) {
  const size=Number(track.format.content_length);
  if(!Number.isSafeInteger(size) || size<=0 || size>16*1024*1024)return;
  const url=new URL(track.whole_url || track.stream_url,location.origin);
  if(url.origin!==location.origin || url.pathname!=='/api/music/stream' ||
      url.searchParams.get('id')!==track.id || url.searchParams.has('preview'))return;
  url.searchParams.set('whole','true');
  const response=await fetch(url,{signal,credentials:'same-origin',redirect:'error'});
  if(!response.ok) {
    const {error}=await response.json().catch(()=>({}));
    if(response.status===429 || ['PLAYBACK_VERIFICATION_REQUIRED','PLAYBACK_VERIFICATION_PENDING','NOT_PLAYABLE','SESSION_EXPIRED'].includes(error?.code)) {
      throw Object.assign(new Error(error?.message||'请稍后重试。'),{code:error?.code});
    }
    return;
  }
  if(response.status!==200 || !response.headers.get('content-type')?.startsWith('audio/') ||
     (response.headers.has('content-length') && Number(response.headers.get('content-length'))!==size)) {
    await response.body?.cancel();
    return;
  }
  const blob=await response.blob();
  if(blob.size===size)return blob;
}
