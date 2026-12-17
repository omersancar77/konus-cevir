import {CAPTURE_KEY, TOKEN_KEY, supportedUrl, validToken, subtitle} from './common.js';
const urlFor = path => chrome.runtime.getURL(path);
async function startWithDeadline(message) {
  let timeout;
  try {
    return await Promise.race([
      chrome.runtime.sendMessage(message),
      new Promise((_,reject) => { timeout = setTimeout(() => reject(Error('Sekme sesi zamanında açılamadı.')), 6000); })
    ]);
  } finally {
    clearTimeout(timeout);
  }
}
async function state() {
  return (await chrome.storage.session.get(CAPTURE_KEY))[CAPTURE_KEY] || null;
}
async function sendTab(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, {target:'overlay', ...message}, {frameId:0});
  } catch {
    return false;
  }
}
async function stop(reason = '', expectedId) {
  const current = await state();
  if (!current || (expectedId && expectedId !== current.id)) return;
  await chrome.storage.session.remove(CAPTURE_KEY);
  // Closing the offscreen document also releases the stream and pending fetch.
  try { await chrome.offscreen.closeDocument(); } catch {}
  await sendTab(current.tabId, {kind:'stop', id:current.id, reason});
  await chrome.action.setBadgeText({tabId:current.tabId,text:''}).catch(() => {});
  if (reason) await chrome.storage.session.set({yerelLastError:reason});
}
async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes:['OFFSCREEN_DOCUMENT'], documentUrls:[urlFor('offscreen.html')]
  });
  if (!contexts.length) {
    await chrome.offscreen.createDocument({
      url:'offscreen.html', reasons:['USER_MEDIA'],
      justification:'Kullanıcının başlattığı sekme sesi yakalama ve geri oynatma.'
    });
  }
}
async function start({tabId, token}) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.active || !supportedUrl(tab.url)) throw Error('Önce etkin bir X veya Instagram sekmesine geçin.');
  if (!validToken(token)) throw Error('Yerel sunucu anahtarını kontrol edin.');
  const old = await state();
  if (old) throw Error('Bir sekme zaten çevriliyor. Önce onu durdurun.');
  await chrome.storage.session.set({[TOKEN_KEY]:token, yerelLastError:''});
  const id = crypto.randomUUID();
  const current = {id, tabId, url:tab.url, starting:true};
  await chrome.storage.session.set({[CAPTURE_KEY]:current});
  try {
    const streamId = await chrome.tabCapture.getMediaStreamId({targetTabId:tabId});
    await ensureOffscreen();
    // Injection is limited to the explicitly selected tab's main frame.
    await chrome.scripting.executeScript({target:{tabId}, files:['overlay.js']});
    const recheck = await chrome.tabs.get(tabId);
    if (!recheck.active || recheck.url !== current.url) throw Error('Sekme değişti. Altyazıyı yeniden başlatın.');
    const overlay = await sendTab(tabId,{kind:'start',id,url:current.url});
    if (!overlay?.ok) throw Error('Altyazı bu sekmede açılamadı.');
    const response = await startWithDeadline({target:'offscreen', kind:'start', id, streamId, token, playing:overlay.playing});
    if (!response?.ok) throw Error(response?.error || 'Sekme sesi başlatılamadı.');
    await chrome.storage.session.set({[CAPTURE_KEY]:{...current, starting:false}});
    await chrome.action.setBadgeBackgroundColor({tabId,color:'#b01435'});
    await chrome.action.setBadgeText({tabId,text:'AÇIK'});
  } catch (error) {
    await stop(error.message, id);
    throw error;
  }
}
let pending = Promise.resolve();
function serial(fn) {
  const run = pending.then(fn, fn);
  pending = run.catch(() => {});
  return run;
}
chrome.runtime.onMessage.addListener((message,sender,reply) => {
  if (message?.target !== 'worker' || sender.id !== chrome.runtime.id) return;
  const popup = !sender.tab && sender.url === urlFor('popup.html');
  const offscreen = !sender.tab && sender.url === urlFor('offscreen.html');
  const overlay = sender.tab && sender.frameId === 0 && supportedUrl(sender.url);
  const run = async () => {
    if (popup) {
      if (message.kind === 'status') {
        const [current, options] = await Promise.all([state(),chrome.storage.session.get([TOKEN_KEY,'yerelLastError'])]);
        return {ok:true, active:!!current, activeTabId:current?.tabId,
                token:options[TOKEN_KEY] || '', error:options.yerelLastError || ''};
      }
      if (message.kind === 'start') await serial(() => start(message));
      else if (message.kind === 'stop') await serial(() => stop());
      else return {ok:false};
      return {ok:true};
    }
    const current = await state();
    if (!current || current.id !== message.id) return {ok:false};
    if (overlay && sender.tab.id === current.tabId && message.kind === 'stop') {
      await serial(() => stop('', current.id));
      return {ok:true};
    }
    if (overlay && sender.tab.id === current.tabId && message.kind === 'playing') {
      await chrome.runtime.sendMessage({target:'offscreen',kind:'playing',id:current.id,playing:message.playing === true});
      return {ok:true};
    }
    if (offscreen && message.kind === 'error') {
      await serial(() => stop(subtitle(message.error) || 'Altyazı durdu.', current.id));
      return {ok:true};
    }
    if (offscreen && message.kind === 'subtitle') {
      const delivered = await sendTab(current.tabId,{kind:'subtitle', id:current.id, text:subtitle(message.text)});
      if (!delivered?.ok) {
        await serial(() => stop('Altyazı sekmesi kapandı.', current.id));
      }
      return {ok:true};
    }
    return {ok:false};
  };
  run().then(reply, error => reply({ok:false,error:subtitle(error.message) || 'Altyazı başlatılamadı.'}));
  return true;
});
const stopTab = (tabId, reason, shouldStop = () => true) => {
  serial(async () => {
    const current = await state();
    if (current?.tabId === tabId && shouldStop(current)) await stop(reason,current.id);
  }).catch(() => {});
};
chrome.tabs.onRemoved.addListener(tabId => stopTab(tabId,'Altyazı sekmesi kapandı.'));
chrome.tabs.onReplaced.addListener((_,tabId) => stopTab(tabId,'Altyazı sekmesi değişti.'));
chrome.tabs.onUpdated.addListener((tabId,info) => {
  if (info.status === 'loading' || info.url) {
    stopTab(tabId, 'Sekmede sayfa değişti. Altyazıyı yeniden başlatın.',
      current => info.status === 'loading' || info.url !== current.url);
  }
});
chrome.tabCapture.onStatusChanged.addListener(info => {
  if (['stopped','error'].includes(info.status)) {
    stopTab(info.tabId,'Sekme sesi sona erdi.',current => !current.starting);
  }
});
