(() => {
  if (globalThis.munmaekLoaded) return;
  globalThis.munmaekLoaded = true;

  const ignoredSubtrees = 'script,style,noscript,template,pre,kbd,samp,svg,math,canvas,iframe,form,input,textarea,select,option,[role="textbox"],[hidden],[inert],[aria-hidden="true"],[translate="no"],.notranslate,[data-ad-slot],ins.adsbygoogle';
  const excluded = ignoredSubtrees + ',code';
  const blocks = 'p,li,td,th,h1,h2,h3,h4,h5,h6,dt,dd,blockquote,figcaption,caption,button,summary,section,div,body';
  const rendered = new Map();
  let reader, scanTimer, needsScan = false;
  let labels = new WeakMap();
  let fragments = new WeakMap();
  const batchLimits = {count:24, chars:2800};
  const maxParallelBatches = 4;
  let phase = 'idle', detail = '', applied = 0, total = 0, active, combination;
  const status = () => ({phase,detail,applied,total,following:!!reader,activeBatches:active?.working.size || 0,canRestore:rendered.size > 0});
  let paintFloat, pendingStart;
  const repaint = () => paintFloat?.(status());

  function closeRun() {
    const run = active;
    active = undefined;
    if (run) for (const port of run.ports) port.disconnect();
  }
  function stopReading() {
    clearTimeout(scanTimer);
    scanTimer = undefined;
    needsScan = false;
    reader?.view.close();
    reader = undefined;
  }
  function restore() {
    stopReading();
    closeRun();
    labels = new WeakMap();
    fragments = new WeakMap();
    for (const [node,record] of rendered) {
      if (!node.isConnected || node.data !== record.translated) continue;
      if (record.insertedInto && node.parentNode === record.insertedInto) node.remove();
      else if (!record.insertedInto) node.data = record.original;
    }
    rendered.clear();
    phase = 'idle'; detail = ''; total = 0; applied = 0;
  }

  function splitText(text) {
    const pieces = [];
    const limit = batchLimits.chars;
    while (text.length > limit) {
      const prefix = text.slice(0,limit);
      const lastSentence = [...prefix.matchAll(/(?:[.!?](?=\s)|[。！？])\s*/gu)].at(-1);
      const cut = lastSentence?.index >= limit / 2 ? lastSentence : [...prefix.matchAll(/\s+/gu)].at(-1);
      let end = cut?.index >= limit / 2 ? cut.index + cut[0].length : limit;
      if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      pieces.push(text.slice(0,end));
      text = text.slice(end);
    }
    pieces.push(text);
    return pieces;
  }

  function menuContext(node, text) {
    if (text.length > 96) return;
    const control = node.parentElement.closest('a[href],button,[role="menuitem"]');
    const nav = control?.closest('nav,[role="navigation"],[role="menu"],[role="menubar"]');
    if (!nav || control.textContent.trim() !== text) return;
    let destination = '';
    if (control.matches('a[href]')) {
      const url = new URL(control.href,location.href);
      if (url.origin !== location.origin || url.search) return;
      destination = url.pathname + url.hash;
    }
    const key = JSON.stringify([nav.getAttribute('role') || nav.tagName,
      nav.getAttribute('aria-label') || nav.getAttribute('aria-labelledby') || nav.id,
      control.getAttribute('role') || control.tagName,control.getAttribute('aria-controls'),
      node.parentElement.closest('[lang]')?.lang || '',destination]);
    if (key.length <= 400) return key;
  }

  // Only reuse a whole control label within the same list or card collection.
  // Identical words inside prose or in controls with different meanings stay independent.
  function labelKey(node,text) {
    if (text.length > 64) return;
    const control = node.parentElement.closest('button,a[href],[role="button"],[role="menuitem"]');
    if (!control || control.textContent.trim() !== text || control.closest('p,blockquote')) return;
    const scope = control.closest('ul,ol,table,nav,[role="list"],[role="menu"]') || control.closest('article')?.parentElement;
    if (!scope) return;
    const key = JSON.stringify([control.tagName,control.getAttribute('role'),control.getAttribute('type'),
      control.getAttribute('aria-label'),control.title,control.closest('[lang]')?.lang,text]);
    return {scope,key};
  }

  function collect() {
    const groups = new Map(), entries = [], eligible = new WeakSet();
    for (const {node,inView,partRank} of reader.view.select()) {
      if (/^\s*(?:https?:\/\/|www\.)\S+\s*$/i.test(node.data)) continue;
      const block = node.parentElement.closest(blocks) || node.parentElement;
      eligible.add(node);
      for (let el = node.parentElement; el && !eligible.has(el); el = el.parentElement) {
        eligible.add(el);
        if (el === block) break;
      }
      if (!groups.has(block)) groups.set(block,{id:groups.size,context:'',hasLiteral:false,inView:false,count:0});
      const group = groups.get(block);
      let fragment = fragments.get(node);
      if (fragment && node.data !== fragment.current) {
        fragments.delete(node);
        fragment = undefined;
      }
      if (!node.parentElement.closest('code') && (fragment || node.length > batchLimits.chars)) {
        if (!fragment) {
          const parts = splitText(node.data);
          fragment = {original:node.data,current:node.data,parts,done:new Set()};
          fragments.set(node,fragment);
        }
        group.fragmented = true;
        let offset = 0;
        for (const [index,part] of fragment.parts.entries()) {
          const begin = offset;
          offset += part.length;
          if (fragment.done.has(index) || !/\p{L}/u.test(part)) continue;
          const rank = partRank(begin,offset);
          if (rank >= 0) entries.push({fragment,node,index,part,text:part.trim(),group,inView:rank === 0});
        }
        continue;
      }
      group.inView ||= inView;
      const literal = node.parentElement.closest('code') || !/\p{L}/u.test(node.data);
      if (group.context.length < 600) {
        const fragment = node.data.slice(0, literal ? 120 : 600);
        group.context = (group.context + fragment).slice(0,600);
        if (literal) group.hasLiteral = true;
      }
      if (literal) continue;
      const text = node.data.trim();
      entries.push({node,part:node.data,text,group,inView,menu:menuContext(node,text)});
      group.count++;
    }
    for (const [block,group] of groups) {
      if (!group.fragmented && group.count > 1 && block.matches('p,li,dt,dd,figcaption,blockquote,h1,h2,h3,h4,h5,h6') &&
          !block.closest('nav,[role="menu"],[role="navigation"]')) {
        group.inline = munmaekInline.prepare(block,eligible);
      }
    }
    const units = [], inlineGroups = new Set(), repeated = new Map();
    for (const entry of entries) {
      const {group} = entry;
      if (group.inline && inlineGroups.has(group)) continue;
      if (group.inline) inlineGroups.add(group);
      const unit = group.inline ? {inline:group.inline,text:group.inline.text,group} : entry;
      // Hangul-only words need no model when Korean is the target. Keep mixed
      // prose and ambiguous scripts eligible. Evaluate the whole linked unit.
      if (/^ko(?:-|$)/i.test(reader.language) && /\p{Script=Hangul}/u.test(unit.text) &&
          !/\p{L}/u.test(unit.text.replace(/\p{Script=Hangul}/gu,''))) continue;
      const label = !unit.inline && !unit.fragment && labelKey(unit.node,unit.text);
      if (label) {
        let scope = repeated.get(label.scope);
        if (!scope) repeated.set(label.scope,scope = new Map());
        const first = scope.get(label.key);
        if (first) { (first.copies ??= []).push(unit); continue; }
        scope.set(label.key,unit);
        unit.label = label;
      }
      unit.previousEntry = units.at(-1);
      units.push(unit);
    }
    return units.filter(e => e.inView ?? e.group.inView).concat(units.filter(e => !(e.inView ?? e.group.inView)));
  }

  function takeBatch(run) {
    const start = run.cursor;
    const limits = start === 0 ? run.firstLimits : batchLimits;
    let groupStart = start;
    let size = 0;
    while (run.cursor < run.entries.length) {
      const entry = run.entries[run.cursor];
      if (run.cursor > start && entry.group !== run.entries[run.cursor-1].group) groupStart = run.cursor;
      // A marked-up paragraph is a single entry, even if larger than the
      // soft character target. Defer a trailing partial group when possible.
      if (run.cursor > start && (run.cursor - start >= limits.count || size + entry.text.length > limits.chars)) {
        if (groupStart > start) run.cursor = groupStart;
        break;
      }
      size += entry.text.length;
      run.cursor++;
    }
    return run.entries.slice(start,run.cursor);
  }

  function sendBatch(run, port, batch) {
    // Include read-only literals (e.g. a function name or an isolated number)
    // when they supply meaning missing from the translatable pieces.
    const groups = [...new Set(batch.map(entry => entry.group))];
    const context = groups.filter(group => group.hasLiteral).slice(0,4)
      .map(group => ({group:group.id, text:group.context}));
    // Another request may still be translating the preceding paragraph.
    // Always use source neighbours, adding their translations when available.
    const preceding = batch[0].previousEntry;
    const previous = [preceding?.previousEntry,preceding].filter(Boolean).map(entry => {
      const source = entry.text.slice(0,180);
      return entry.translation ? source + ' → ' + entry.translation.slice(0,180) : source;
    }).join('\n');
    port.postMessage({provider:run.provider,language:run.language,title:run.title,previous,context,progressive:true,reportActivity:true,
      segments:batch.map(({text,group,inline,menu},id) => ({id,text,group:group.id,inline:!!inline,menu}))});
  }

  function apply(run, batch, texts) {
    for (const [i,entry] of batch.entries()) {
      if (texts[i] === null || entry.translation !== undefined) continue;
      const value = texts[i];
      applyEntry(run,entry,value);
      for (const copy of entry.copies || []) applyEntry(run,copy,value);
      if (entry.label) {
        const {scope,key} = entry.label;
        let cache = labels.get(scope);
        if (!cache) labels.set(scope,cache = new Map());
        cache.set(key,value);
        if (cache.size > 128) cache.delete(cache.keys().next().value);
      }
    }
  }

  function applyEntry(run,entry,value) {
    if (entry.fragment) {
      const {fragment,node,index,part} = entry;
      entry.translation = value;
      if (!node.isConnected || node.data !== fragment.current || node.parentElement?.closest(excluded) || node.parentElement?.isContentEditable) return;
      fragment.parts[index] = part.match(/^\s*/u)[0] + value + part.match(/\s*$/u)[0];
      fragment.done.add(index);
      fragment.current = fragment.parts.join('');
      rendered.set(node,{original:fragment.original,translated:fragment.current});
      if (node.data !== fragment.current) { node.data = fragment.current; run.changed = true; }
      if (fragment.done.size === fragment.parts.length) fragments.delete(node);
      applied++;
      return;
    }
    if (entry.inline) {
      const original = entry.text;
      const translated = original.match(/^\s*/u)[0] + value.trim() + original.match(/\s*$/u)[0];
      if (munmaekInline.apply(entry.inline,translated,rendered,excluded)) {
        applied++;
        if (translated !== original) run.changed = true;
      }
      entry.translation = value;
      return;
    }
    const {node,part} = entry;
    entry.translation = value;
    if (!node.isConnected || node.data !== part || node.parentElement?.closest(excluded) || node.parentElement?.isContentEditable) return;
    const translated = part.match(/^\s*/u)[0] + value + part.match(/\s*$/u)[0];
    rendered.set(node,{original:part,translated});
    if (translated !== part) { node.data = translated; run.changed = true; }
    applied++;
  }

  function start(provider, language) {
    if (active) return;
    const key = provider + '/' + language;
    if (combination !== key) restore();
    combination = key;
    for (const [node,record] of rendered) {
      if (!node.isConnected || node.data !== record.translated) rendered.delete(node);
    }
    if (!reader) {
      reader = {provider,language,url:location.href.split('#')[0],
        view:munmaekReading({blocks,ignored:ignoredSubtrees,onChange:scheduleScan,rendered,fragments})};
    }
    needsScan = false;
    clearTimeout(scanTimer);
    scanTimer = undefined;
    if (document.hidden) { phase = 'done'; detail = ''; return; }
    const candidates = collect();
    detail = ''; applied = 0;
    total = candidates.reduce((sum,e) => sum + 1 + (e.copies?.length || 0),0);
    const run = {ports:new Set(),working:new Set(),provider,language,title:document.title.slice(0,300),cursor:0,changed:false};
    const entries = [];
    for (const entry of candidates) {
      const cached = entry.label && labels.get(entry.label.scope)?.get(entry.label.key);
      if (cached) apply(run,[entry],[cached]);
      else entries.push(entry);
    }
    if (!entries.length) { phase = 'done'; return; }
    const chars = entries.reduce((sum,entry) => sum + entry.text.length,0);
    const estimate = Math.ceil(Math.max(entries.length / batchLimits.count,chars / batchLimits.chars));
    // Give visible text a head start, without deliberately creating a nearly
    // empty final request just to make the first batch smaller.
    const firstLimits = {
      count:Math.max(10, entries.length - (estimate-1)*batchLimits.count),
      chars:Math.max(1100, chars - (estimate-1)*batchLimits.chars)
    };
    Object.assign(run,{entries,firstLimits});
    active = run; phase = 'running';
    while (active === run && run.cursor < entries.length && run.ports.size < maxParallelBatches) openPort(run);
  }

  function scheduleScan(event) {
    if (!reader) return;
    if (location.href.split('#')[0] !== reader.url) { perform({action:'restore'}); return; }
    needsScan = true;
    if (active && (event?.type === 'scroll' || event?.type === 'resize' || document.hidden)) active.viewMoved = true;
    if (active && !active.viewMoved) return;
    if (scanTimer !== undefined && event?.type !== 'scroll') return;
    clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      scanTimer = undefined;
      if (active?.viewMoved) {
        // Other tabs can occupy every native slot. Release this tab's queued
        // ports before a batch from a superseded viewport gets a turn.
        for (const port of active.ports) {
          if (active.working.has(port)) continue;
          active.ports.delete(port);
          port.disconnect();
        }
        if (!active.ports.size) { closeRun(); phase = 'done'; repaint(); }
      }
      if (reader && !active && !document.hidden) perform({action:'start',provider:reader.provider,language:reader.language});
    },160);
  }

  function openPort(run) {
    const port = chrome.runtime.connect({name:'translate'});
    run.ports.add(port);
    let batch = takeBatch(run);
    function fail(message) {
      if (active !== run) return;
      stopReading(); closeRun(); phase = 'error'; detail = message;
      repaint();
    }
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (run.ports.has(port)) fail('번역 연결이 끊겼습니다. 다시 시도해 주세요.');
    });
    port.onMessage.addListener(reply => {
      if (active !== run || !run.ports.has(port)) return;
      if (reply.started) { run.working.add(port); return; }
      if (!reply.partial) run.working.delete(port);
      if (reply.error && !reply.texts) return fail(reply.error);
      if (!Array.isArray(reply.texts) || reply.texts.length !== batch.length ||
          !reply.texts.every(t => ((reply.error || reply.partial) && t === null) || (typeof t === 'string' && t.trim()))) return fail('번역 응답을 읽지 못했습니다.');
      apply(run,batch,reply.texts);
      if (reply.error) return fail(reply.error);
      if (reply.partial) { repaint(); return; }
      if (!run.viewMoved && !document.hidden && run.cursor < run.entries.length) {
        batch = takeBatch(run);
        sendBatch(run,port,batch);
        repaint();
        return;
      }
      run.ports.delete(port);
      port.disconnect();
      if (run.ports.size) { repaint(); return; }
      closeRun(); phase = 'done';
      if (needsScan) scheduleScan();
      else if (applied < total) detail = `번역 ${applied} / ${total} · 페이지가 바뀌어 일부 원문을 건너뛰었습니다.`;
      else if (!run.changed) detail = '번역 결과가 원문과 같습니다. 선택한 번역 언어를 확인해 주세요.';
      repaint();
    });
    sendBatch(run,port,batch);
  }

  function perform(msg) {
    if (msg.action === 'status') return status();
    pendingStart = undefined;
    try {
      if (msg.action === 'start') start(msg.provider,msg.language);
      if (msg.action === 'restore') restore();
      if (msg.action === 'stop' && (reader || active)) { stopReading(); closeRun(); phase = 'stopped'; detail = ''; }
    } catch {
      stopReading(); closeRun(); phase = 'error'; detail = '페이지의 텍스트를 읽을 수 없습니다.';
    }
    repaint();
    return status();
  }

  async function quickAction(action) {
    if (action === 'options') {
      try {
        if (await chrome.runtime.sendMessage({action})) return;
      } catch { /* An orphaned control can remain after an extension reload. */ }
      detail = '설정을 열 수 없습니다. 페이지를 새로고침해 주세요.';
      if (!active) phase = 'error';
      repaint();
      return;
    }
    if (action === 'restore') return perform({action});
    if (action === 'toggle' && active) return perform({action:'stop'});
    if (action === 'toggle' && phase === 'done' && (reader || rendered.size)) return perform({action:'restore'});
    if (pendingStart) return status();
    const ticket = pendingStart = {};
    try {
      const {provider,targetLanguage} = await munmaekPreferences();
      if (pendingStart === ticket) return perform({action:'start',provider,language:targetLanguage});
    } catch {
      if (pendingStart === ticket) {
        phase = 'error'; detail = '확장 프로그램에 연결할 수 없습니다. 페이지를 새로고침해 주세요.';
        repaint();
      }
    } finally {
      if (pendingStart === ticket) pendingStart = undefined;
    }
    return status();
  }

  chrome.runtime.onMessage.addListener((msg,sender,reply) => {
    if (sender.id !== chrome.runtime.id) return;
    if (msg?.action === 'toggle') {
      quickAction('toggle').then(reply);
      return true;
    }
    if (['start','status','restore','stop'].includes(msg?.action)) reply(perform(msg));
  });
  if (document.documentElement instanceof HTMLElement && document.body && document.contentType !== 'application/pdf') {
    paintFloat = munmaekFloat(quickAction);
    repaint();
  }
  addEventListener('pagehide', () => {
    pendingStart = undefined;
    if (reader || active) perform({action:'stop'});
  });
})();
