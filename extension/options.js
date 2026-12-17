const language = document.getElementById('language');
const group = document.querySelector('fieldset');
const providers = [...document.querySelectorAll('[name=provider]')];
const statusLine = document.getElementById('status');
const geminiSetup = document.getElementById('gemini-setup');

async function initialize() {
  try {
    const settings = await munmaekPreferences();
    const name = new Intl.DisplayNames(['ko'],{type:'language'}).of(settings.defaultLanguage);
    language.options[0].textContent = 'Chrome 기본 · ' + name;
    language.value = [...language.options].some(o => o.value === settings.language) ? settings.language : 'auto';
    const selected = providers.find(p => p.value === settings.provider) || providers.find(p => p.value === 'codex');
    selected.checked = true;
    geminiSetup.hidden = selected.value !== 'gemini';
    language.disabled = group.disabled = false;
  } catch {
    statusLine.textContent = '설정을 불러오지 못했습니다. 페이지를 새로고침해 주세요.';
  }
}

document.addEventListener('change',async ({target}) => {
  const key = target === language ? 'language' : target.name;
  if (!['language','provider'].includes(key)) return;
  if (key === 'provider') geminiSetup.hidden = target.value !== 'gemini';
  try {
    await chrome.storage.local.set({[key]:target.value});
    statusLine.textContent = '저장했습니다. 다음 번역부터 적용됩니다.';
  } catch {
    statusLine.textContent = '설정을 저장하지 못했습니다. 다시 시도해 주세요.';
  }
});
initialize();
