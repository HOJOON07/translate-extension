// One grammar in the content script and the native host. Only numbered tokens
// describe structure. Everything between them is plain text.
(() => {
  function parse(text) {
    const parts = [], tokens = [], stack = [], pairs = [];
    let last = 0;
    for (const match of text.matchAll(/⟦(\/?)(\d+)⟧/gu)) {
      parts.push(text.slice(last,match.index));
      const id = Number(match[2]);
      if (match[1]) {
        if (!stack.length || stack.pop() !== id) return null;
        pairs[id].end = parts.length;
      } else {
        if (String(id) !== match[2] || id !== pairs.length) return null;
        pairs.push({start:parts.length});
        stack.push(id);
      }
      tokens.push(match[0]);
      last = match.index + match[0].length;
    }
    parts.push(text.slice(last));
    if (!tokens.length || stack.length || parts.some(s => /[⟦⟧]/u.test(s))) return null;
    return {parts,tokens,pairs};
  }

  function translatedParts(original, translation) {
    const result = parse(translation);
    if (!original || !result || result.tokens.length !== original.tokens.length ||
        !original.tokens.every((token,i) => token === result.tokens[i])) return null;
    for (const {start,end} of original.pairs) {
      const hadLabel = !!original.parts.slice(start,end).join('').trim();
      if (hadLabel !== !!result.parts.slice(start,end).join('').trim()) return null;
    }
    return result.parts;
  }

  const api = {parse,translatedParts};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.munmaekMarkers = api;
})();
