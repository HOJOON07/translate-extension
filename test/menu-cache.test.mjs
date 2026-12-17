import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {readFileSync} from 'node:fs';

const workerSource = readFileSync(new URL('../extension/background.js',import.meta.url),'utf8');
const menu = {id:0,text:'Settings',group:0,menu:'navigation/sidebar/settings'};
const body = {id:1,text:'Settings',group:1};
const request = {language:'ko',provider:'codex',progressive:true,segments:[menu,body]};
const event = () => {
  const listeners = [];
  return {addListener(fn) { listeners.push(fn); },emit(value) { return Promise.all(listeners.map(fn => fn(value))); }};
};
function worker(store) {
  const hosts = [];
  const runtime = {id:'test',onMessage:event(),onConnect:event(),connectNative() {
    const host = {onMessage:event(),onDisconnect:event(),postMessage(req) {this.request=structuredClone(req);},disconnect() {}};
    hosts.push(host);
    return host;
  }};
  const session = {async get() {return structuredClone(store);},async set(values) {Object.assign(store,structuredClone(values));}};
  runInNewContext(workerSource,{chrome:{runtime,storage:{session},action:{onClicked:event()}},URL});
  return {hosts, page(path='/article',incognito=false) {
    const page = {name:'translate',sender:{id:'test',tab:{incognito},frameId:0,url:new URL(path,'https://docs.example').href},
      onMessage:event(),onDisconnect:event(),replies:[],postMessage(reply){this.replies.push(structuredClone(reply));}};
    runtime.onConnect.emit(page);
    return page;
  }};
}

test('navigation cache survives worker restarts, shows hits before misses and isolates scope',async () => {
  const store = {};
  const first = worker(store);
  const a = first.page();
  await a.onMessage.emit(request);
  assert.deepEqual(first.hosts[0].request.segments.map(s=>s.id),[0,1]);
  await first.hosts[0].onMessage.emit({partial:true,texts:['설정',null]});
  await first.hosts[0].onMessage.emit({texts:['설정','설정값']});
  assert.deepEqual(a.replies.map(r=>r.texts),[['설정',null],['설정','설정값']]);

  const next = worker(store);
  const b = next.page('/another-article');
  await b.onMessage.emit({...request,segments:[{...body,id:0},{...menu,id:1}]});
  assert.deepEqual(b.replies,[{partial:true,texts:[null,'설정']}]);
  assert.deepEqual(next.hosts[0].request.segments.map(s=>[s.id,s.group]),[[0,1]]);
  await next.hosts[0].onMessage.emit({texts:['새 본문']});
  assert.deepEqual(b.replies.at(-1).texts,['새 본문','설정']);
  const only = next.page();
  await only.onMessage.emit({...request,segments:[menu]});
  assert.equal(next.hosts.length,1,'all hits should not start a native process');
  assert.deepEqual(only.replies.at(-1).texts,['설정']);

  for (const [page,change] of [
    [next.page('https://other.example/docs'),{}], [next.page('/private',true),{}],
    [next.page(),{provider:'claude'}],[next.page(),{language:'ja'}],
    [next.page(),{segments:[{...menu,menu:'navigation/admin/settings'}]}]
  ]) {
    const before = next.hosts.length;
    await page.onMessage.emit({...request,segments:[menu],...change});
    assert.equal(next.hosts.length,before+1);
    assert.equal(page.replies.length,0);
    await page.onDisconnect.emit();
  }
});

test('native jobs share four slots across tabs; cached hits, cancellation and retries respect the queue',async () => {
  const app = worker({});
  const pages = Array.from({length:8},(_,i) => app.page('/page-'+i));
  for (let i=0; i<7; i++) {
    await pages[i].onMessage.emit({...request,reportActivity:true,title:String(i)});
  }
  const started = () => app.hosts.map(h => h.request.title);
  assert.deepEqual(started(),['0','1','2','3']);
  assert.deepEqual(pages.map(p=>p.replies.some(r=>r.started)),[true,true,true,true,false,false,false,false]);
  await app.hosts[1].onMessage.emit({partial:true,texts:['설정',null]});
  assert.equal(app.hosts.length,4,'partial translation released a running retry');
  await pages[7].onMessage.emit({...request,segments:[menu]});
  assert.deepEqual(pages[7].replies.at(-1).texts,['설정'],'cache waited on native capacity');
  await pages[4].onDisconnect.emit();
  await app.hosts[1].onMessage.emit({texts:['설정','본문']});
  assert.deepEqual(started(),['0','1','2','3','5'],'queued cancellation or FIFO order');
  assert.equal(pages[5].replies.at(-1).started,true);
  assert.deepEqual(app.hosts[4].request.segments.map(s=>s.group),[1],'resent a menu translated while queued');
  await pages[1].onDisconnect.emit();
  assert.equal(app.hosts.length,5,'released the same slot twice');
  await pages[2].onDisconnect.emit();
  assert.deepEqual(started(),['0','1','2','3','5','6'],'active cancellation did not wake next job');
});
