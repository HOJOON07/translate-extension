(() => {
  if (globalThis.munmaekLoaded) return;
  globalThis.munmaekLoaded = true;

  const ignoredSubtrees = 'script,style,noscript,template,pre,kbd,samp,svg,math,canvas,iframe,form,input,textarea,select,option,[role="textbox"],[hidden],[inert],[aria-hidden="true"],[translate="no"],.notranslate';
  const excluded = ignoredSubtrees + ',code';
  const blocks = 'p,li,td,th,h1,h2,h3,h4,h5,h6,dt,dd,blockquote,figcaption,caption,button,summary,section,div,body';
  const rendered = new Map();
  const batchLimits = {count:24, chars:2800};
  const maxParallelBatches = 4;
  let phase = 'idle', detail = '', applied = 0, total = 0, active, combination;
  const status = () => ({phase,detail,applied,total,activeBatches:active?.working.size || 0,canRestore:rendered.size > 0});
  let paintFloat, pendingStart;
  const repaint = () => paintFloat?.(status());

  function closeRun() {
    const run = active;
    active = undefined;
    if (run) for (const port of run.ports) port.disconnect();
  }
  function restore() {
    closeRun();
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

  function collect() {
    const groups = new Map(), entries = [], eligible = new WeakSet();
    const viewportWidth = document.documentElement.clientWidth || innerWidth;
    const viewportHeight = document.documentElement.clientHeight || innerHeight;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          if (node.matches(ignoredSubtrees) || node.isContentEditable) return NodeFilter.FILTER_REJECT;
          const style = getComputedStyle(node);
          if (style.display === 'none' || style.contentVisibility === 'hidden') return NodeFilter.FILTER_REJECT;
          eligible.add(node);
          return NodeFilter.FILTER_SKIP;
        }
        if (!node.data.trim() || rendered.get(node)?.translated === node.data) return NodeFilter.FILTER_SKIP;
        const parent = node.parentElement;
        const style = getComputedStyle(parent);
        if (style.visibility !== 'visible' || (!parent.getClientRects().length && style.display !== 'contents')) {
          return NodeFilter.FILTER_SKIP;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    if (document.body.matches(excluded) || document.body.isContentEditable || document.body.closest('[translate="no"],.notranslate')) return [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      eligible.add(node);
      const block = node.parentElement.closest(blocks);
      if (!groups.has(block)) {
        const rect = block.getBoundingClientRect();
        const inView = rect.top < viewportHeight && rect.bottom > 0 && rect.left < viewportWidth && rect.right > 0;
        groups.set(block,{id:groups.size, context:'', hasLiteral:false, inView, count:0});
      }
      const group = groups.get(block);
      const literal = node.parentElement.closest('code') || !/\p{L}/u.test(node.data);
      if (group.context.length < 600) {
        const fragment = node.data.slice(0, literal ? 120 : 600);
        group.context = (group.context + fragment).slice(0,600);
        if (literal) group.hasLiteral = true;
      }
      if (literal) continue;
      const pieces = splitText(node.data);
      const record = {node,original:node.data,parts:pieces.slice(),remaining:0,received:0};
      for (const [index,part] of pieces.entries()) {
        const text = part.trim();
        if (!text) continue;
        const menu = pieces.length === 1 ? menuContext(node,text) : undefined;
        entries.push({record,index,part,text,group,menu});
        group.count++;
        record.remaining++;
      }
    }
    for (const [block,group] of groups) {
      if (group.count > 1 && block.matches('p,li,dt,dd,figcaption,blockquote,h1,h2,h3,h4,h5,h6') &&
          !block.closest('nav,[role="menu"],[role="navigation"]')) {
        group.inline = munmaekInline.prepare(block,eligible);
      }
    }
    const units = [];
    for (const entry of entries) {
      const {group} = entry;
      if (group.inline && units.at(-1)?.group === group) continue;
      const unit = group.inline ? {inline:group.inline,text:group.inline.text,group} : entry;
      unit.previousEntry = units.at(-1);
      units.push(unit);
    }
    return units.filter(e => e.group.inView).concat(units.filter(e => !e.group.inView));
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
      if (entry.inline) {
        const original = entry.text;
        const translated = original.match(/^\s*/u)[0] + texts[i].trim() + original.match(/\s*$/u)[0];
        if (munmaekInline.apply(entry.inline,translated,rendered,excluded)) {
          applied++;
          if (translated !== original) run.changed = true;
        }
        entry.translation = texts[i];
        continue;
      }
      const {record,index,part} = entry;
      entry.translation = texts[i];
      record.parts[index] = part.match(/^\s*/u)[0] + texts[i] + part.match(/\s*$/u)[0];
      record.received++;
      if (--record.remaining === 0 && record.node.isConnected && record.node.data === record.original &&
          !record.node.parentElement?.closest(excluded) && !record.node.parentElement?.isContentEditable) {
        const translated = record.parts.join('');
        rendered.set(record.node,{original:record.original,translated});
        if (translated !== record.original) {
          record.node.data = translated;
          run.changed = true;
        }
        applied += record.received;
      }
    }
  }

  function start(provider, language) {
    if (active) return;
    const key = provider + '/' + language;
    if (combination !== key) restore();
    combination = key;
    for (const [node,record] of rendered) {
      if (!node.isConnected || node.data !== record.translated) rendered.delete(node);
    }
    const entries = collect();
    detail = ''; applied = 0; total = entries.length;
    if (!total) { phase = 'done'; detail = '새로 번역할 텍스트가 없습니다.'; return; }
    const chars = entries.reduce((sum,entry) => sum + entry.text.length,0);
    const estimate = Math.ceil(Math.max(entries.length / batchLimits.count,chars / batchLimits.chars));
    // Give visible text a head start, without deliberately creating a nearly
    // empty final request just to make the first batch smaller.
    const firstLimits = {
      count:Math.max(10, entries.length - (estimate-1)*batchLimits.count),
      chars:Math.max(1100, chars - (estimate-1)*batchLimits.chars)
    };
    const run = {ports:new Set(),working:new Set(),entries,provider,language,title:document.title.slice(0,300),cursor:0,changed:false,firstLimits};
    active = run; phase = 'running';
    while (active === run && run.cursor < entries.length && run.ports.size < maxParallelBatches) openPort(run);
  }

  function openPort(run) {
    const port = chrome.runtime.connect({name:'translate'});
    run.ports.add(port);
    let batch = takeBatch(run);
    function fail(message) {
      if (active !== run) return;
      closeRun(); phase = 'error'; detail = message;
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
      if (run.cursor < run.entries.length) {
        batch = takeBatch(run);
        sendBatch(run,port,batch);
        repaint();
        return;
      }
      run.ports.delete(port);
      port.disconnect();
      if (run.ports.size) { repaint(); return; }
      closeRun(); phase = 'done';
      if (applied < total) detail = `번역 ${applied} / ${total} · 페이지가 바뀌어 일부 원문을 건너뛰었습니다.`;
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
      if (msg.action === 'stop' && active) { closeRun(); phase = 'stopped'; detail = ''; }
    } catch {
      closeRun(); phase = 'error'; detail = '페이지의 텍스트를 읽을 수 없습니다.';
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
    if (action === 'toggle' && phase === 'done' && rendered.size) return perform({action:'restore'});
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
    if (active) perform({action:'stop'});
  });
})();
