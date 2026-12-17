'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname,'..',file),'utf8');
const common = read('common.js').replaceAll('export ', '');
const load = (ctx, file) => vm.runInContext(read(file).replace(/^import .*?;\n/m,''), ctx, {filename:file});
const turn = () => new Promise(resolve => setImmediate(resolve));
function emitter() { return {addListener(fn) { this.listener = fn; }}; }
function factory(detail={}) {
  const ctx = vm.createContext({URL,Blob,AbortController,Error,setTimeout,clearTimeout,crypto:globalThis.crypto,...detail});
  vm.runInContext(common,ctx);
  return ctx;
}
test('only audited exact sites, loopback and bounded subtitle text', () => {
  const ctx = factory();
  for (const value of ['https://x.com/video','https://www.instagram.com/reel/a','https://twitter.com/'])
    assert.equal(ctx.supportedUrl(value),true);
  for (const value of ['https://x.com.evil.test','http://x.com','https://foo.instagram.com','https://instagr.am','https://x.com:4433','javascript:alert(1)','https://foo@x.com','https://example.org'])
    assert.equal(ctx.supportedUrl(value),false);
  assert.equal(ctx.validToken('xxxxxxxxxxxxxxxx'),true);
  assert.equal(ctx.validToken('x\nyxxxxxxxxxxxxxx'),false);
  assert.equal(ctx.subtitle('a'.repeat(800)).length, 500);
  const manifest = JSON.parse(read('manifest.json'));
  assert.deepEqual(manifest.host_permissions,['http://127.0.0.1/*']);
  assert.doesNotMatch(JSON.stringify(manifest), /<all_urls>|webRequest|"tabs"|"\*:\/\//);
  assert.match(manifest.content_security_policy.extension_pages,/connect-src http:\/\/127\.0\.0\.1:8766/);
});
test('worker starts only from its popup in supported active tab; navigation closes capture', async () => {
  const calls = [], store = {};
  const changed = emitter(), message = emitter(), removed = emitter(), replaced = emitter(), captureStatus = emitter();
  let tab = {id:5,active:true,url:'https://example.org/'};
  const runtime = {id:'test',getURL:name=>'chrome-extension://test/'+name,onMessage:message,getContexts:async()=>[],
    sendMessage:async msg=>{calls.push(msg);return {ok:true};}};
  const storage = {session:{
    get:async keys=>Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(k=>[k,store[k]])),
    set:async obj=>Object.assign(store,obj), remove:async key=>delete store[key]
  }};
  const tabs = {get:async()=>tab, onUpdated:changed, onRemoved:removed,onReplaced:replaced,sendMessage:async (...args)=>{
    calls.push(args[1]); return {ok:true,playing:true};
  }};
  const ctx = factory({chrome:{runtime,storage,tabs,
    tabCapture:{getMediaStreamId:async opts=>{calls.push(opts);return 'actual-tab-stream'},onStatusChanged:captureStatus},
    offscreen:{createDocument:async()=>{},closeDocument:async()=>{calls.push('closed')}},
    scripting:{executeScript:async opts=>{calls.push(opts);}},
    action:{setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{}}
  }});
  load(ctx,'background.js');
  const popup = {id:'test',url:runtime.getURL('popup.html')};
  const request = (msg,sender=popup)=>new Promise(resolve=>message.listener({target:'worker',...msg},sender,resolve));
  const details = {kind:'start',token:'abcdefghijklmnop',tabId:5};
  assert.equal((await request(details)).ok,false);
  assert.equal(calls.length,0);
  tab = {id:5,active:true,url:'https://x.com/status/1'};
  assert.equal((await request(details,{id:'test',url:runtime.getURL('popup.html'),tab})).ok,false);
  assert.equal(calls.length,0);
  assert.equal((await request(details)).ok,true);
  assert.equal(calls.filter(x=>x?.targetTabId).length,1);
  assert.equal(calls.find(x=>x.kind==='start'&&x.target==='offscreen').playing,true);
  assert.equal(store.yerelCapture.tabId,5);
  changed.listener(123,{url:'https://example.org/'});
  await turn();
  assert.ok(store.yerelCapture);
  changed.listener(5,{url:'https://x.com/status/2'});
  await turn();
  assert.ok(!store.yerelCapture);
  assert.ok(calls.includes('closed'));
});
test('offscreen consumes audio-only tab source, independent chunks, single in-flight loopback job',async()=>{
  let timers = new Map(), counter=0, open;
  const recs=[], requests=[], dispatched=[], message=emitter();
  class Recorder extends EventTarget {
    static isTypeSupported(mime) { return mime==='audio/webm;codecs=opus'; }
    constructor(stream) { super(); this.state='inactive'; this.stream=stream; recs.push(this); }
    start() { this.state='recording'; }
    stop() { this.state='inactive'; const part=new Event('dataavailable');
      part.data=new Blob(['webm']); this.dispatchEvent(part); this.dispatchEvent(new Event('stop')); }
  }
  const track = Object.assign(new EventTarget(),{stop() {}});
  const media = {getTracks:()=>[track],getAudioTracks:()=>[track]};
  const ctx=factory({
    MediaRecorder:Recorder,navigator:{mediaDevices:{getUserMedia:async arg=>{open=arg;return media}}},
    AudioContext:class {state='running'; createMediaStreamSource(){return {connect(){}}} async resume(){} async close(){}},
    chrome:{runtime:{id:'test',getURL:n=>'chrome-extension://test/'+n,onMessage:message,
      sendMessage:async msg=>{dispatched.push(msg);}}},
    window:new EventTarget(),
    setTimeout:(fn,ms)=>{timers.set(++counter,{fn,ms});return counter;},
    clearTimeout:id=>timers.delete(id),
    fetch:(url,options)=>new Promise(resolve=>requests.push({url,options,resolve})),
  });
  load(ctx,'offscreen.js');
  const ask=(kind,detail={})=>new Promise(resolve=>message.listener({kind,target:'offscreen',id:'s1',...detail},
     {id:'test',url:'chrome-extension://test/background.js'},resolve));
  assert.equal((await ask('start',{streamId:'s',token:'abcdefghijklmnop',playing:true})).ok,true);
  assert.equal(open.audio.mandatory.chromeMediaSource,'tab');
  assert.equal(open.video,false);
  function finishChunk(){
    const [id,item]=[...timers].find(([,v])=>v.ms===2850);
    timers.delete(id); item.fn();
  }
  finishChunk();
  finishChunk(); // While fetch is active, the second recording is dropped.
  assert.equal(requests.length,1);
  assert.equal(recs.length,3);
  assert.equal(requests[0].url,'http://127.0.0.1:8766/translate');
  assert.equal(requests[0].options.headers['X-Yerel-Token'],'abcdefghijklmnop');
  assert.equal(requests[0].options.redirect,'error');
  requests[0].resolve({ok:true,json:async()=>({text:'Türkçe sonuç'})});
  await turn();
  assert.equal(dispatched[0].text,'Türkçe sonuç');
  finishChunk();
  assert.equal(requests.length,2);
  await ask('playing',{playing:false});
  assert.ok(requests[1].options.signal.aborted);
});
