import {LOCAL_ENDPOINT,subtitle} from './common.js';
const CHUNK_MS = 2850;
const MAX_BLOB = 512000;
const MIME = 'audio/webm;codecs=opus';
let current = null;
function notify(session,kind,payload={}) {
  chrome.runtime.sendMessage({target:'worker',kind,id:session.id,...payload}).catch(() => {});
}
function release(session) {
  if (current === session) current = null;
  clearTimeout(session.timer);
  session.pending?.abort();
  if (session.recorder?.state === 'recording') session.recorder.stop();
  session.stream?.getTracks().forEach(track => track.stop());
  session.audio?.close().catch(() => {});
}
function fail(session,error) {
  if (session !== current) return;
  release(session);
  notify(session,'error',{error});
}
async function processAudio(session,blob,generation) {
  if (!session.playing || generation !== session.generation || blob.size === 0 ||
      blob.size > MAX_BLOB || session.pending || current !== session) return;
  const control = new AbortController();
  session.pending = control;
  const timeout = setTimeout(() => control.abort('timeout'), 15000);
  try {
    const response = await fetch(LOCAL_ENDPOINT,{
      method:'POST', body:blob, redirect:'error', credentials:'omit', cache:'no-store',
      signal:control.signal, referrerPolicy:'no-referrer',
      headers:{'Content-Type':'audio/webm','X-Yerel-Token':session.token}
    });
    const result = await response.json();
    if (current !== session || generation !== session.generation || control.signal.aborted) return;
    if (!response.ok) throw Error(subtitle(result?.error) || 'Yerel çeviri sunucusu hata bildirdi.');
    notify(session,'subtitle',{text:subtitle(result?.text)});
  } catch (error) {
    if (current === session && generation === session.generation) {
      if (control.signal.reason === 'timeout') {
        fail(session,'Yerel çeviri 15 saniyede yanıt vermedi. Sunucuyu kontrol edin.');
      } else if (!control.signal.aborted) {
        fail(session,error instanceof TypeError ? 'Yerel sunucuya bağlanılamadı. Sunucuyu ve eklenti kimliğini kontrol edin.' :
          (subtitle(error.message) || 'Yerel çeviri başarısız.'));
      }
    }
  } finally {
    clearTimeout(timeout);
    if (session.pending === control) session.pending = null;
  }
}
function record(session) {
  if (current !== session || !session.playing || session.recorder) return;
  let recorder;
  try {
    // A fresh recorder for every chunk supplies its own WebM header.
    recorder = new MediaRecorder(session.stream,{mimeType:MIME,audioBitsPerSecond:32000});
    session.recorder = recorder;
    const generation = session.generation;
    const parts = [];
    recorder.addEventListener('dataavailable',event => {
      if (event.data.size > 0) parts.push(event.data);
    });
    recorder.addEventListener('error',() => fail(session,'Sekme ses kaydı kesildi.'));
    recorder.addEventListener('stop',() => {
      if (session.recorder === recorder) session.recorder = null;
      if (current !== session || !session.playing) return;
      if (generation === session.generation && parts.length) {
        void processAudio(session,new Blob(parts,{type:'audio/webm'}),generation);
      }
      record(session);
    },{once:true});
    recorder.start();
    session.timer = setTimeout(() => {
      if (recorder.state === 'recording') recorder.stop();
    },CHUNK_MS);
  } catch {
    fail(session,'Chrome bu sekmenin sesini WebM olarak kaydedemedi.');
  }
}
function setPlaying(session,playing) {
  if (current !== session || session.playing === playing) return;
  session.playing = playing;
  session.generation++;
  if (!playing) {
    clearTimeout(session.timer);
    session.pending?.abort();
    if (session.recorder?.state === 'recording') session.recorder.stop();
  } else {
    record(session);
  }
}
async function start({id,streamId,token,playing}) {
  if (current) throw Error('Sekme sesi zaten alınıyor.');
  if (!MediaRecorder.isTypeSupported(MIME)) throw Error('Bu tarayıcı WebM/Opus kaydını desteklemiyor.');
  const session = {id,token,generation:0,playing:false};
  current = session;
  try {
    // Never ask for a microphone, system sound or video stream.
    const stream = await navigator.mediaDevices.getUserMedia({
      audio:{mandatory:{chromeMediaSource:'tab',chromeMediaSourceId:streamId}},video:false
    });
    if (current !== session) {
      stream.getTracks().forEach(track => track.stop());
      throw Error('İşlem durduruldu.');
    }
    session.stream = stream;
    const tracks = stream.getAudioTracks();
    if (!tracks.length) throw Error('Bu sekmede ses alınamadı.');
    tracks.forEach(track => track.addEventListener('ended', () => fail(session,'Sekme sesi sona erdi.'), {once:true}));
    session.audio = new AudioContext();
    const source = session.audio.createMediaStreamSource(stream);
    source.connect(session.audio.destination);
    await session.audio.resume();
    if (session.audio.state !== 'running') throw Error('Chrome sekme sesini geri oynatamadı.');
    setPlaying(session,playing === true);
  } catch (error) {
    release(session);
    throw error;
  }
}
chrome.runtime.onMessage.addListener((message,sender,reply) => {
  if (message?.target !== 'offscreen' || sender.id !== chrome.runtime.id ||
      (sender.url && sender.url !== chrome.runtime.getURL('background.js'))) return;
  if (message.kind === 'start') {
    start(message).then(() => reply({ok:true}),error => reply({ok:false,error:subtitle(error.message)}));
    return true;
  }
  if (message.kind === 'playing' && current?.id === message.id) {
    setPlaying(current,message.playing === true);
    reply({ok:true});
  }
});
window.addEventListener('pagehide',() => { if (current) release(current); });
