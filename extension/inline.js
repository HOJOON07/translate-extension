// Describe a prose block without serializing HTML or exposing its attributes.
// Slots on either side of an inline element let a verb move after a link in Korean.
(() => {
  const supported = new Set(['A','B','STRONG','I','EM','SPAN','U','S','SMALL','MARK']);
  function prepare(block, eligible) {
    const snapshots = [], slots = [], tokens = [], literals = [];
    let nextId = 0;
    function walk(parent) {
      const children = [...parent.childNodes];
      snapshots.push({parent,children});
      let nodes = [];
      function slot(before) {
        slots.push({parent,before,nodes,source:nodes.map(n => n.data).join('')});
        nodes = [];
      }
      for (const child of children) {
        if (child.nodeType === Node.TEXT_NODE) {
          if (/[⟦⟧]/u.test(child.data) || (child.data.trim() && !eligible.has(child))) return false;
          nodes.push(child);
        } else {
          const literal = (child.tagName === 'CODE' && child.textContent.length <= 120) ||
            (supported.has(child.tagName) && !child.children.length && !/\p{L}/u.test(child.textContent));
          if ((!literal && !supported.has(child.tagName)) || nextId >= 16 || !child.textContent.trim() ||
              child.isContentEditable || !eligible.has(child)) return false;
          slot(child);
          const id = nextId++;
          tokens.push('⟦' + id + '⟧');
          if (literal) {
            literals.push({node:child,text:child.textContent});
            slots.push({literal:true,source:''});
          } else if (!walk(child)) return false;
          tokens.push('⟦/' + id + '⟧');
        }
      }
      slot(null);
      return true;
    }
    if (!walk(block) || !tokens.length) return null;
    const text = slots.map((slot,i) => slot.source + (tokens[i] || '')).join('');
    if (text.length > 3600) return null;
    const format = munmaekMarkers.parse(text);
    return {slots,snapshots,literals,format,text};
  }

  function apply(unit, translation, rendered, excluded) {
    const target = munmaekMarkers.translatedParts(unit.format,translation);
    if (!target) return false;
    // Check the entire block before changing any slot. A framework may have
    // replaced a node, or the user may have edited it while the CLI was running.
    for (const {parent,children} of unit.snapshots) {
      if (!parent.isConnected || parent.isContentEditable || parent.closest(excluded) ||
          parent.childNodes.length !== children.length || children.some((node,i) => parent.childNodes[i] !== node)) return false;
    }
    if (unit.literals.some(({node,text}) => node.textContent !== text) ||
        unit.slots.some(slot => !slot.literal && slot.nodes.map(n => n.data).join('') !== slot.source)) return false;
    for (const [i,slot] of unit.slots.entries()) {
      if (slot.literal) continue;
      const value = target[i];
      if (!slot.nodes.length && value) {
        const node = document.createTextNode(value);
        slot.parent.insertBefore(node,slot.before);
        rendered.set(node,{original:'',translated:value,insertedInto:slot.parent});
      }
      for (const [j,node] of slot.nodes.entries()) {
        const translated = value === slot.source ? node.data : j === 0 ? value : '';
        rendered.set(node,{original:node.data,translated});
        if (node.data !== translated) node.data = translated;
      }
    }
    return true;
  }
  globalThis.munmaekInline = {prepare,apply};
})();
