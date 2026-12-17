// Only short navigation labels enter this cache. Session storage is in memory
// and survives service-worker restarts for the duration of the browser session.
const cacheName = 'menu-translations-v1';
const cacheLimit = 512;
let cachePromise, saving = Promise.resolve();

chrome.action.onClicked.addListener(async tab => {
  if (!tab.id) return;
  const toggle = () => chrome.tabs.sendMessage(tab.id,{action:'toggle'},{frameId:0});
  try {
    // An already open tab, or a site with access set to "on click", may
    // not have received the declarative content scripts yet.
    if (await toggle()) return;
  } catch { /* Inject using the activeTab grant below. */ }
  try {
    const files = chrome.runtime.getManifest().content_scripts[0].js;
    if (!/^https?:/.test(tab.url)) throw new Error();
    await chrome.scripting.executeScript({target:{tabId:tab.id},files});
    await toggle();
  } catch {
    await chrome.action.setTitle({tabId:tab.id,title:'이 페이지에서는 Chrome이 번역을 허용하지 않습니다.'}).catch(() => {});
    await chrome.action.setBadgeText({tabId:tab.id,text:'×'}).catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((message,sender,reply) => {
  if (sender.id !== chrome.runtime.id || message?.action !== 'options') return;
  chrome.runtime.openOptionsPage().then(() => reply(true),() => reply(false));
  return true;
});

function menuCache() {
  cachePromise ??= chrome.storage.session.get(cacheName)
    .then(data => new Map(data[cacheName] || [])).catch(() => new Map());
  return cachePromise;
}

function saveMenus(cache) {
  while (cache.size > cacheLimit) cache.delete(cache.keys().next().value);
  saving = saving.then(() => chrome.storage.session.set({[cacheName]:[...cache]})).catch(() => {});
}

// The native host may retry an incomplete batch. Hold its slot until the
// final response so opening more tabs cannot multiply concurrent CLI calls.
const maxActiveBatches = 4;
const waiting = new Set();
let activeBatches = 0;
function startWaitingBatches() {
  while (activeBatches < maxActiveBatches && waiting.size) {
    const start = waiting.values().next().value;
    waiting.delete(start);
    activeBatches++;
    start();
  }
}

// Each port owns at most one native process. All-cache hits need no CLI.
chrome.runtime.onConnect.addListener(page => {
  if (page.name !== 'translate' || page.sender?.id !== chrome.runtime.id ||
      page.sender.frameId !== 0 || !page.sender.tab || !/^https?:/.test(page.sender.url)) return;
  const origin = new URL(page.sender.url).origin;
  const incognito = !!page.sender.tab.incognito;
  let open = true, host, pending, ownsSlot = false;

  function releaseSlot() {
    waiting.delete(startNativeBatch);
    if (ownsSlot) {
      ownsSlot = false;
      activeBatches--;
      startWaitingBatches();
    }
  }

  function finish(reply) {
    pending = undefined;
    releaseSlot();
    if (open) page.postMessage(reply);
  }

  function nativeReply(reply) {
    if (!open || !pending) return;
    const {texts,missing,keys,cache,request} = pending;
    if (!Array.isArray(reply.texts) || reply.texts.length !== missing.length ||
        !reply.texts.every(t => ((reply.error || reply.partial) && t === null) || (typeof t === 'string' && t.trim()))) {
      return finish({texts,error:reply.error || '번역 응답을 읽지 못했습니다.'});
    }
    let changed = false;
    reply.texts.forEach((text,i) => {
      const id = missing[i];
      if (text === null || texts[id] !== null) return;
      texts[id] = text;
      if (keys[id] && text.length <= 256) {
        cache.set(keys[id],text);
        changed = true;
      }
    });
    if (changed) saveMenus(cache);
    if (!reply.partial || reply.error) return finish({texts,error:reply.error});
    if (request.progressive) page.postMessage({partial:true,texts});
  }

  function connectHost() {
    const port = chrome.runtime.connectNative('local.munmaek.translator');
    port.onMessage.addListener(nativeReply);
    port.onDisconnect.addListener(() => {
      const detail = chrome.runtime.lastError?.message || '';
      if (!open) return;
      finish({texts:pending?.texts,error:/not found|forbidden/i.test(detail)
        ? 'Chrome이 로컬 번역 호스트를 찾지 못했습니다. 프로젝트에서 node scripts/install.mjs를 실행해 주세요.'
        : '로컬 번역 호스트 연결이 종료되었습니다. 설치 명령을 다시 실행한 뒤 시도해 주세요.'});
      open = false;
      page.disconnect();
    });
    return port;
  }

  function startNativeBatch() {
    ownsSlot = true;
    try {
      const {request,keys,texts,cache} = pending;
      // A different tab may have translated one of these labels while queued.
      const missing = pending.missing.filter(index => {
        if (!keys[index] || !cache.has(keys[index])) return true;
        texts[index] = cache.get(keys[index]);
        return false;
      });
      if (!missing.length) return finish({texts});
      if (missing.length < pending.missing.length && request.progressive) page.postMessage({partial:true,texts});
      pending.missing = missing;
      const segments = missing.map((index,id) => {
        const {text,group,inline} = request.segments[index];
        return {id,text,group,inline};
      });
      host ??= connectHost();
      host.postMessage({...request,segments});
      if (request.reportActivity) page.postMessage({started:true});
    } catch {
      finish({error:'로컬 번역 연결을 시작하지 못했습니다.'});
    }
  }

  page.onMessage.addListener(async request => {
    if (!open || pending) return;
    try {
      const keys = request.segments.map(({menu,text,inline}) => !inline && typeof menu === 'string' && menu.length <= 400 && text.length <= 96
        ? JSON.stringify([incognito,origin,request.provider,request.language,menu,text]) : null);
      pending = {request};
      const cache = keys.some(Boolean) ? await menuCache() : null;
      if (!open) return;
      const texts = keys.map(key => key ? cache.get(key) ?? null : null);
      const missing = texts.flatMap((text,i) => text === null ? [i] : []);
      pending = {request,keys,texts,missing,cache};
      if (!missing.length) return finish({texts});
      if (request.progressive && missing.length < texts.length) page.postMessage({partial:true,texts});
      waiting.add(startNativeBatch);
      startWaitingBatches();
    } catch {
      finish({error:'로컬 번역 연결을 시작하지 못했습니다.'});
    }
  });
  page.onDisconnect.addListener(() => {
    open = false;
    host?.disconnect();
    releaseSlot();
  });
});
