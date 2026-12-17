globalThis.munmaekPreferences = async () => {
  const [settings, languages] = await Promise.all([
    chrome.storage.local.get({provider:'codex',language:'auto'}),
    chrome.i18n.getAcceptLanguages()
  ]);
  const first = languages[0] || chrome.i18n.getUILanguage();
  const defaultLanguage = Intl.getCanonicalLocales(first.replaceAll('_','-'))[0];
  return {...settings, defaultLanguage, targetLanguage:settings.language === 'auto' ? defaultLanguage : settings.language};
};
