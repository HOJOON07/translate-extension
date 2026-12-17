globalThis.munmaekFloat = function mountFloat(onAction) {
  const host = document.createElement('div');
  host.setAttribute('data-munmaek-float',chrome.runtime.id);
  host.setAttribute('translate','no');
  host.lang = 'ko';
  const root = host.attachShadow({mode:'closed'});
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    :host {
      all: initial !important; position: fixed !important; z-index: 2147483647 !important;
      top: 62% !important; right: max(10px, env(safe-area-inset-right)) !important;
      display: block !important; width: max-content !important; height: auto !important;
      direction: ltr !important; writing-mode: horizontal-tb !important;
      font: 600 13px/1.4 system-ui, sans-serif !important; color-scheme: light !important;
    }
    * { box-sizing: border-box }
    [hidden] { display: none !important }
    button { font: inherit; cursor: pointer; border: 0; margin: 0; color: inherit }
    button:focus-visible { outline: 3px solid #efbb52; outline-offset: -3px }
    .bar { display: flex; align-items: stretch; border-radius: 22px; background: #20574e;
      color: white; box-shadow: 0 2px 9px #122a2933, 0 0 0 1px #ffffffbf }
    .bar button { background: transparent; min-height: 40px }
    .bar button:hover { background: #16443c }
    .main { display: flex; align-items: center; gap: 7px; padding: 0 9px 0 13px; border-radius: 22px 0 0 22px }
    .mark { color: #d8f1c9; font: 700 17px/1 system-ui, sans-serif }
    .bar .more { position: relative; width: 28px; padding: 0; border-radius: 0 22px 22px 0 }
    .more::before { content: ''; position: absolute; left: 0; top: 28%; height: 44%; border-left: 1px solid #ffffff4d }
    .more::after { content: ''; display: inline-block; width: 6px; height: 6px; border: solid currentColor;
      border-width: 0 1.5px 1.5px 0; transform: translateY(-2px) rotate(45deg) }
    .more[aria-expanded="true"]::after { transform: rotate(225deg) }
    .panel { position: absolute; right: 0; bottom: calc(100% + 8px); width: 196px; max-width: 90vw;
      max-height: 55vh; overflow: auto; padding: 5px; background: #fff; color: #213d37;
      border: 1px solid #d6dfd7; border-radius: 12px; box-shadow: 0 4px 18px #122a2924 }
    .panel button { display: block; width: 100%; background: transparent; text-align: start;
      padding: 9px 10px; border-radius: 7px }
    .panel button:hover { background: #edf3ed }
    .detail { margin: 3px 5px; padding: 5px; font-weight: 400; overflow-wrap: anywhere }
    .detail:empty { display: none }
    .busy .mark { border: 2px solid #ffffff57; border-top-color: white; width: 14px; height: 14px;
      border-radius: 50%; animation: spin .9s linear infinite }
    @keyframes spin { to { transform: rotate(360deg) } }
    @media (prefers-reduced-motion: reduce) { .busy .mark { animation: none } }
  `);
  root.adoptedStyleSheets = [sheet];

  function element(tag, className, parent, text = '') {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    if (tag === 'button') node.type = 'button';
    parent.append(node);
    return node;
  }

  const bar = element('div','bar',root);
  const main = element('button','main',bar);
  const mark = element('span','mark',main,'文');
  mark.setAttribute('aria-hidden','true');
  const label = element('span','label',main);
  const more = element('button','more',bar);
  more.title = '번역 메뉴';
  more.setAttribute('aria-label',more.title);
  const panel = element('div','panel',root);
  panel.id = 'actions';
  more.setAttribute('aria-controls',panel.id);
  const detail = element('p','detail',panel);
  detail.setAttribute('role','status');
  const rescan = element('button','',panel,'새로 보이는 텍스트 번역');
  const restore = element('button','',panel,'원문 보기');
  const settings = element('button','',panel,'번역 설정');

  function setMenu(open) {
    panel.hidden = !open;
    more.setAttribute('aria-expanded',String(open));
  }
  setMenu(false);
  more.addEventListener('click',event => {
    if (event.isTrusted) setMenu(panel.hidden);
  });
  root.addEventListener('keydown',event => {
    if (event.key === 'Escape' && !panel.hidden) {
      event.stopPropagation();
      setMenu(false);
      more.focus();
    }
  });
  document.addEventListener('pointerdown',event => {
    if (!panel.hidden && !event.composedPath().includes(host)) setMenu(false);
  },true);
  function handle(button, action) {
    button.addEventListener('click',event => {
      if (!event.isTrusted) return;
      if (!panel.hidden && button !== main) more.focus();
      setMenu(false);
      onAction(action);
    });
  }
  handle(main,'toggle');
  handle(rescan,'rescan');
  handle(restore,'restore');
  handle(settings,'options');

  // Clean up an orphaned control if the unpacked extension was reloaded.
  document.documentElement.querySelector(':scope > [data-munmaek-float="' + chrome.runtime.id + '"]')?.remove();
  document.documentElement.append(host);
  let previousPhase;
  return state => {
    const running = state.phase === 'running';
    const translated = state.phase === 'done' && state.canRestore;
    const waiting = state.phase === 'done' && state.following && !translated;
    const retry = state.phase === 'error', resume = state.phase === 'stopped';
    const percent = Math.floor(100 * state.applied / (state.total || 1)) + '%';
    label.textContent = running ? percent : translated ? '원문' : waiting ? '대기' : retry ? '재시도' : resume ? '이어서' : '번역';
    mark.textContent = running ? '' : '文';
    bar.classList.toggle('busy',running);
    main.title = running ? '현재 구간 번역 중지 · ' + percent : translated ? '원문 보기' : waiting ? '스크롤 번역 끄기' :
      retry ? '다시 번역' : resume ? '이어서 번역' : '이 페이지 번역';
    main.setAttribute('aria-label',main.title);
    detail.textContent = state.detail || (running ? '현재 구간 · ' + state.applied + ' / ' + state.total :
      state.following ? '스크롤하면 다음 구간을 번역합니다.' : '');
    rescan.hidden = !translated;
    restore.hidden = !state.canRestore || translated;
    if (state.phase !== previousPhase && state.detail && (retry || state.phase === 'done')) setMenu(true);
    previousPhase = state.phase;
  };
};
