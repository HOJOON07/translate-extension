// Index text locally once. IntersectionObserver narrows later scans to nearby
// blocks. A text range and its clipping ancestors decide what may leave the tab.
globalThis.munmaekReading = function watchReading({blocks, ignored, onChange, rendered, fragments}) {
  const buckets = new Map(), owners = new WeakMap(), nearby = new Set();
  const neverRead = 'script,style,noscript,template,pre,kbd,samp,svg,math,canvas,iframe,form,input,textarea,select,option';
  const height = () => document.documentElement.clientHeight || innerHeight;
  let observer, margin, closed = false;
  function observeGeometry() {
    observer?.disconnect();
    margin = height();
    observer = new IntersectionObserver(entries => {
      if (closed) return;
      let changed = false;
      for (const {target,isIntersecting} of entries) {
        if (!buckets.has(target) || nearby.has(target) === isIntersecting) continue;
        if (isIntersecting) nearby.add(target); else nearby.delete(target);
        changed = true;
      }
      if (changed) onChange();
    },{rootMargin:'0px 0px ' + margin + 'px 0px'});
    for (const block of buckets.keys()) observer.observe(block);
  }
  function unlink(node) {
    const block = owners.get(node);
    if (!block) return;
    owners.delete(node);
    const nodes = buckets.get(block);
    nodes.delete(node);
    if (!nodes.size) {
      buckets.delete(block);
      nearby.delete(block);
      observer.unobserve(block);
    }
  }
  function index(node) {
    unlink(node);
    const parent = node.parentElement;
    if (!parent || !node.data.trim() || parent.closest(neverRead)) return;
    let block = parent.closest(blocks) || parent;
    while (!buckets.has(block) && block.parentElement && getComputedStyle(block).display === 'contents') block = block.parentElement;
    if (!buckets.has(block)) {
      buckets.set(block,new Set());
      observer.observe(block);
      const rect = block.getBoundingClientRect();
      if (rect.bottom > 0 && rect.top < 2 * height()) nearby.add(block);
    }
    buckets.get(block).add(node);
    owners.set(node,block);
  }
  function walk(root, visit) {
    if (root.nodeType === Node.TEXT_NODE) return visit(root);
    if (root.nodeType !== Node.ELEMENT_NODE || root.matches(neverRead)) return;
    const walker = document.createTreeWalker(root,NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,{
      acceptNode(node) {
        if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
        return node.matches(neverRead) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
      }
    });
    while (walker.nextNode()) visit(walker.currentNode);
  }
  function resize(event) {
    if (margin !== height()) observeGeometry();
    onChange(event);
  }
  observeGeometry();
  walk(document.body,index);
  const updates = new MutationObserver(records => {
    let changed = false;
    for (const record of records) {
      if (record.type === 'characterData') {
        if (rendered.get(record.target)?.translated === record.target.data) continue;
        index(record.target);
      } else if (record.type === 'childList') {
        for (const node of record.removedNodes) walk(node,unlink);
        for (const node of record.addedNodes) if (node.isConnected) walk(node,index);
      }
      changed = true;
    }
    if (changed) onChange();
  });
  updates.observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true,
    attributeFilter:['hidden','open','aria-hidden','inert','translate','class','style']});
  document.addEventListener('scroll',onChange,{capture:true,passive:true});
  document.addEventListener('visibilitychange',onChange);
  addEventListener('resize',resize);

  function select() {
    const windowHeight = height();
    const viewport = {left:0,top:0,right:document.documentElement.clientWidth || innerWidth,bottom:windowHeight * 2};
    const cache = new Map(), range = document.createRange(), selected = [];
    function clip(element) {
      if (!element) return viewport;
      if (cache.has(element)) return cache.get(element);
      let area = clip(element.parentElement);
      if (area) {
        const style = getComputedStyle(element);
        const parent = element.parentElement;
        if ((parent?.tagName === 'DETAILS' && !parent.open && element !== parent.querySelector(':scope > summary')) ||
            element.matches(ignored) || element.isContentEditable || style.display === 'none' ||
            style.contentVisibility === 'hidden' || style.opacity === '0' || style.clipPath === 'inset(50%)') area = null;
        else if (element !== document.body && element !== document.documentElement &&
                 (style.overflowX !== 'visible' || style.overflowY !== 'visible' || style.clip !== 'auto')) {
          const r = element.getBoundingClientRect();
          if (style.clip !== 'auto' && r.width <= 1 && r.height <= 1) area = null;
          else area = {
            left:style.overflowX === 'visible' ? area.left : Math.max(area.left,r.left),
            right:style.overflowX === 'visible' ? area.right : Math.min(area.right,r.right),
            top:style.overflowY === 'visible' ? area.top : Math.max(area.top,r.top),
            bottom:style.overflowY === 'visible' ? area.bottom : Math.min(area.bottom,r.bottom)
          };
        }
      }
      cache.set(element,area);
      return area;
    }
    for (const block of nearby) {
      for (const node of buckets.get(block)) {
        const parent = node.parentElement;
        if (!parent || !node.isConnected || (parent.tagName === 'DETAILS' && !parent.open) ||
            (rendered.get(node)?.translated === node.data && !fragments.has(node))) continue;
        const area = clip(parent);
        if (!area || area.right <= area.left || area.bottom <= area.top || getComputedStyle(parent).visibility !== 'visible') continue;
        range.selectNodeContents(node);
        const rect = range.getBoundingClientRect();
        if (!rect.width || !rect.height || rect.right <= area.left || rect.left >= area.right ||
            rect.bottom <= area.top || rect.top >= area.bottom) continue;
        selected.push({node,inView:rect.top < windowHeight, partRank(start,end) {
          range.setStart(node,start);
          range.setEnd(node,end);
          const r = range.getBoundingClientRect();
          if (!r.width || !r.height || r.right <= area.left || r.left >= area.right ||
              r.bottom <= area.top || r.top >= area.bottom) return -1;
          return r.top < windowHeight ? 0 : 1;
        }});
      }
    }
    selected.sort((a,b) => a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
    return selected;
  }
  return {select,close() {
    closed = true;
    observer.disconnect();
    updates.disconnect();
    document.removeEventListener('scroll',onChange,true);
    document.removeEventListener('visibilitychange',onChange);
    removeEventListener('resize',resize);
  }};
};
