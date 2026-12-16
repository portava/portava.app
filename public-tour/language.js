// Match the browser's ordered language preferences before initializing the scroll scenes.
(() => {
  const translations = window.rumaziTranslations;
  let messages;
  for (const tag of navigator.languages?.length ? navigator.languages : [navigator.language]) {
    const locale = new Intl.Locale(tag);
    if (locale.language === "en") break;
    const key = locale.language === "zh"
      ? (locale.maximize().script === "Hant" ? "zh-TW" : "zh-CN")
      : locale.language;
    if (translations?.[key]) {
      document.documentElement.lang = key;
      messages = translations[key];
      break;
    }
  }
  const translate = text => messages?.[text] || text;
  window.rumaziText = translate;
  if (!messages) return;
  const manifesto = document.querySelector("[data-manifesto]");
  manifesto.textContent = translate(manifesto.textContent.trim());
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.parentElement.closest("script,style")) continue;
    const key = node.data.trim();
    if (messages[key]) node.data = node.data.replace(key, () => messages[key]);
  }
  for (const attr of ["aria-label", "alt", "data-label"]) {
    document.querySelectorAll("[" + attr + "]").forEach(el => {
      el.setAttribute(attr, translate(el.getAttribute(attr)));
    });
  }
  document.title = translate(document.title);
})();
