(() => {
  if (globalThis.yerelAltyaziInjected) return;
  globalThis.yerelAltyaziInjected = true;
  let id = null, startUrl = '', host, label, line, stop, interval, hideAt, lastPlaying;
  function playingVideo() {
    // tabCapture cannot isolate several simultaneous audio sources in one tab.
    return [...document.querySelectorAll('video')].some(video => {
      if (video.paused || video.ended || video.muted || video.volume === 0 || video.readyState < 2) return false;
      const rect = video.getBoundingClientRect();
      return rect.width >= 32 && rect.height >= 32 && rect.bottom > 0 && rect.right > 0 &&
        rect.top < innerHeight && rect.left < innerWidth;
    });
  }
  function request(kind,detail={}) {
    if (!id) return;
    chrome.runtime.sendMessage({target:'worker',kind,id,...detail}).catch(cleanup);
  }
  function cleanup() {
    clearInterval(interval);
    clearTimeout(hideAt);
    host?.remove();
    id = null;
  }
  function check() {
    if (location.href !== startUrl) {
      request('stop');
      cleanup();
      return;
    }
    const nowPlaying = playingVideo();
    if (nowPlaying !== lastPlaying) {
      lastPlaying = nowPlaying;
      label.textContent = nowPlaying ? 'Yerel altyazı açık' : 'Videoyu oynat';
      if (!nowPlaying) line.textContent = '';
      request('playing',{playing:nowPlaying});
    }
  }
  function activate(message) {
    cleanup();
    id = message.id;
    startUrl = message.url;
    host = document.createElement('div');
    const root = host.attachShadow({mode:'closed'});
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      :host { position:fixed!important; z-index:2147483647!important; bottom:8vh!important; left:50%!important;
        transform:translateX(-50%)!important; width:min(92vw,720px)!important; pointer-events:none!important;
        color:#fff!important; font-family:system-ui,sans-serif!important; text-align:center!important; }
      .line { display:block; margin-bottom:8px; padding:10px 15px; border-radius:8px; background:rgba(0,0,0,.92);
        color:#fff; white-space:pre-wrap; overflow-wrap:anywhere; font-size:clamp(17px,2.5vw,28px); line-height:1.35; }
      .line:empty { display:none; }
      .row { display:inline-flex; gap:8px; align-items:center; border-radius:8px; padding:4px 7px; color:#fff; background:#192b3f;
        box-shadow:0 0 0 1px #8794a2; font-size:12px; }
      button { pointer-events:auto; padding:4px 6px; border:1px solid #dbe7ee; border-radius:4px; color:#fff; background:#263b53; cursor:pointer; }
      button:focus-visible { outline:3px solid #ffcb55; outline-offset:2px; }
    `);
    root.adoptedStyleSheets = [sheet];
    line = document.createElement('span');
    line.className = 'line';
    line.setAttribute('role','status');
    line.setAttribute('aria-live','polite');
    line.setAttribute('aria-atomic','true');
    const row = document.createElement('div');
    row.className = 'row';
    label = document.createElement('span');
    lastPlaying = playingVideo();
    label.textContent = lastPlaying ? 'Yerel altyazı açık' : 'Videoyu oynat';
    stop = document.createElement('button');
    stop.textContent = 'Durdur';
    stop.type = 'button';
    stop.setAttribute('aria-label','Yerel altyazıyı durdur');
    stop.addEventListener('click',() => { request('stop'); cleanup(); });
    row.append(label,stop);
    root.append(line,row);
    document.documentElement.append(host);
    interval = setInterval(check,250);
    return {ok:true,playing:lastPlaying};
  }
  chrome.runtime.onMessage.addListener((message,sender,reply) => {
    if (message?.target !== 'overlay' || sender.id !== chrome.runtime.id || sender.tab || (sender.url && !sender.url.startsWith(chrome.runtime.getURL('')))) return;
    if (message.kind === 'start' && location.href === message.url) {
      reply(activate(message));
      return;
    }
    if (message.id !== id || !id) return;
    if (message.kind === 'stop') {
      if (message.reason) {
        line.textContent = '';
        label.textContent = message.reason;
        stop.remove();
        clearInterval(interval);
        clearTimeout(hideAt);
        hideAt = setTimeout(cleanup,4500);
      } else cleanup();
      reply({ok:true});
    } else if (message.kind === 'subtitle') {
      line.textContent = lastPlaying ? (typeof message.text === 'string' ? message.text : '') : '';
      clearTimeout(hideAt);
      hideAt = setTimeout(() => { if (line) line.textContent = ''; },5200);
      reply({ok:true});
    }
  });
  window.addEventListener('pagehide',() => { request('stop'); cleanup(); });
})();
