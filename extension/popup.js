import {supportedUrl,validToken} from './common.js';
const form = document.getElementById('setup');
const token = document.getElementById('token');
const status = document.getElementById('status');
const start = document.getElementById('start');
const stop = document.getElementById('stop');
let target = null;
let active = false;
function show(text, error = false) {
  status.textContent = text;
  status.classList.toggle('error',error);
}
function buttons(waiting=false) {
  start.disabled = waiting || !target || active;
  stop.disabled = waiting || !active;
  token.disabled = waiting || active;
}
const request = (kind, detail={}) => chrome.runtime.sendMessage({target:'worker',kind,...detail});
async function load() {
  const [[tab],current] = await Promise.all([chrome.tabs.query({active:true,currentWindow:true}),request('status')]);
  if (tab && supportedUrl(tab.url)) target = tab.id;
  active = !!current?.active;
  token.value = current?.token || '';
  buttons();
  if (current?.error) show(current.error,true);
  else if (active) show(current.activeTabId === target ? 'Bu sekmede altyazı açık.' : 'Başka bir sekmede altyazı açık.');
  else if (!target) show('Önce X veya Instagram’da bir video sekmesi açın.');
}
buttons(true);
form.addEventListener('submit',async event => {
  event.preventDefault();
  if (!target || active || start.disabled) return;
  if (!validToken(token.value.trim())) {
    show('Sunucu ekranındaki anahtarı girin.',true);
    return;
  }
  buttons(true);
  show('Sekme sesi bağlanıyor…');
  try {
    const result = await request('start',{tabId:target,token:token.value.trim()});
    if (!result?.ok) throw Error(result?.error || 'Altyazı başlatılamadı.');
    active = true;
    show('Altyazı açık. İlk sonuç birkaç saniye sürebilir.');
  } catch (error) { show(error.message,true); }
  finally { buttons(); }
});
stop.addEventListener('click',async () => {
  buttons(true);
  try {
    if (!(await request('stop'))?.ok) throw Error('Altyazı durdurulamadı.');
    active = false;
    show('Altyazı durduruldu.');
  } catch (error) { show(error.message,true); }
  finally { buttons(); }
});
load().catch(() => show('Eklenti durumu okunamadı. Pencereyi kapatıp yeniden açın.',true));
