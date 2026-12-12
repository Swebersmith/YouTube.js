// OAuth secrets and Google tokens never enter client-side storage.
export function accountPanel({dialog, toast, stop}) {
  const button = document.querySelector('#account');
  const modal = document.querySelector('#modal');
  const loginURL = '/api/auth/google/login';
  const titles = {
    success:'已获得 Google 的 YouTube 只读授权。',
    denied:'没有获得 YouTube 只读权限，请确认后重新授权。',
    failed:'Google 授权没有完成，请重新登录或检查站点配置。',
    cancelled:'已取消 Google 登录。'
  };
  function update(state) {
    button.classList.toggle('signed',state.authenticated);
    button.querySelector('span').textContent=state.authenticated?'已登录':'登录';
    button.title=state.authenticated?'管理 Google 授权':'使用 Google 账号登录';
    button.setAttribute('aria-label',button.title);
  }
  async function call(path) {
    const response=await fetch('/api/auth/'+path,path==='status'
      ? {cache:'no-store'} : {method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
    const result=await response.json().catch(()=>({}));
    if(!response.ok||!result.ok) throw new Error(result.error?.message||'授权服务暂时不可用');
    return result.data;
  }
  async function status() {
    const info=await call('status');
    update(info);
    return info;
  }
  const when=iso=>new Date(iso).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
  const control=(name,text)=>`<button type="button" data-auth="${name}" class="choice">${text}</button>`;
  async function show(notice='') {
    const state=await status();
    let body='';
    if(state.authenticated) {
      body=`<p>已授权 YouTube 只读访问，至 ${when(state.expires_at)} 有效。</p>
        <p class="sub">在网页听歌无需生成 API 令牌。Google 只读授权不能解锁受限歌曲，播放权限由 YouTube 判断。个人歌单和收藏仅保存在此浏览器中。</p>
        <div class="grant-tools">
        ${control('issue','生成 API 令牌 · 最长 10 分钟')}
        ${control('revoke','撤销 API 令牌')}
        ${control('logout','退出登录')}</div>
        <p class="sub">重新生成会让旧令牌立即失效。退出本站会同时撤销 API 令牌。</p>`;
    } else if (state.configured) {
      body=`<p>使用自己的 Google 账号授权本站访问 YouTube。</p>
        <p class="sub">听歌无需登录或生成 API 令牌。登录后可授权本站尝试读取你的音乐库，有效期最长一小时。播放仍受地区、会员和曲目权限限制。</p>
        <a class="google-start" href="${loginURL}">使用 Google 账号登录</a>
        <p class="sub">登录在 Google 官方页面完成。本站不接收账号密码或 Google Cookie。</p>`;
    } else {
      body=`<p>本站尚未启用 Google 登录</p>
        <p class="sub">可以匿名搜索和听歌。需登录验证的歌曲请在 YouTube Music 打开。</p>
        <a class="link" href="https://github.com/Swebersmith/YouTube.js/tree/main/examples/cloudflare-worker#google-oauth" target="_blank" rel="noopener noreferrer">查看站点管理员配置说明 ↗</a>`;
    }
    dialog('Google 账号',`<div class="auth-panel"><div class="auth-message" role="status" hidden></div>${body}<a class="link" href="/privacy" target="_blank" rel="noopener">账号和隐私 ↗</a></div>`);
    if(notice)message(notice);
  }
  function message(text) {
    const area=modal.querySelector('.auth-message');
    if(area) {area.textContent=text;area.hidden=false;}
    else toast(text);
  }
  modal.addEventListener('close',()=>{
    const input=modal.querySelector('#session-key');
    if(input)input.value='';
  });
  modal.addEventListener('click',async e=>{
    const trigger=e.target.closest('[data-auth]');
    if(!trigger)return;
    trigger.disabled=true;
    try {
      switch(trigger.dataset.auth){
        case 'issue': {
          const grant=await call('token');
          if(!modal.open || !trigger.isConnected)return;
          dialog('API 授权',`<div class="auth-panel">
            <div class="auth-message" role="status" hidden></div>
            <p>令牌仅在这里显示一次，至 ${when(grant.expires_at)} 有效。</p>
            <input id="session-key" readonly type="password" autocomplete="off" aria-label="本站 API 令牌">
            <p class="sub">在请求头中使用 Authorization: Bearer &lt;令牌&gt;。持有者可在有效期内读取你的音乐数据，请勿分享。</p>
            <button class="primary" data-auth="copy">复制令牌</button>
            ${control('back','返回账号设置')}</div>`);
          modal.querySelector('#session-key').value=grant.token;
          break;
        }
        case 'copy': {
          const field=modal.querySelector('#session-key');
          try{await navigator.clipboard.writeText(field.value);message('已复制，请妥善保管。');}
          catch {field.type='text';field.select();message('请手动复制已选中的令牌。');}
          break;
        }
        case 'logout':
          await call('logout');stop();update({authenticated:false});modal.close();toast('已退出，本站 API 令牌已失效');break;
        case 'revoke': await call('revoke');message('已撤销 API 令牌。');break;
        case 'back': await show();break;
      }
    } catch(error){message(error.message);}
    finally {trigger.disabled=false;}
  });
  button.onclick=()=>show().catch(e=>toast(e.message));
  const outcome=location.hash.match(/^#auth\/(success|denied|failed|cancelled)$/)?.[1];
  if(outcome) {
    history.replaceState(null,'',location.pathname);
    show(titles[outcome]).catch(e=>toast(e.message));
  } else status().catch(()=>{});
  window.addEventListener('focus',()=>status().catch(()=>{}));
}
