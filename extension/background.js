/*
 * Service worker. Clicking the toolbar button (or Alt+Shift+Y) injects the
 * editor into the current tab, or toggles it if it is already there.
 *
 * Uses activeTab + scripting, so the extension can only touch a page after
 * you invoke it there. Nothing leaves the browser.
 */
const STYLES = ['ui/tokens.css', 'ui/overlay.css', 'ui/panel.css', 'ui/layers.css'];
const SCRIPTS = [
  'content/geometry.js',
  'content/i18n.js',
  'content/icons.js',
  'content/selector.js',
  'content/store.js',
  'content/overlay.js',
  'content/panel.js',
  'content/layers.js',
  'content/main.js',
];

let cssCache = null;

async function loadCss() {
  if (!cssCache) {
    const parts = await Promise.all(STYLES.map((file) => fetch(chrome.runtime.getURL(file)).then((r) => r.text())));
    cssCache = parts.join('\n');
  }
  return cssCache;
}

/** Badge colours come from the design tokens, so there is one place to change them. */
async function tokenColor(name) {
  const css = await loadCss();
  return new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(css)?.[1];
}

/**
 * The badge is for the exception only: a page the editor cannot run on.
 * While the editor is open its panel is on the page, so there is no "on" badge.
 */
async function flag(tabId, restricted) {
  await chrome.action.setBadgeText({ tabId, text: restricted ? '!' : '' });
  await chrome.action.setTitle({ tabId, title: chrome.i18n.getMessage(restricted ? 'restrictedPage' : 'actionTitle') });
  if (!restricted) return;
  const [background, text] = await Promise.all([tokenColor('--yk-color-measure'), tokenColor('--yk-color-on-strong')]);
  if (background) await chrome.action.setBadgeBackgroundColor({ tabId, color: background });
  if (text) await chrome.action.setBadgeTextColor?.({ tabId, color: text });
}

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) return;
  const target = { tabId: tab.id };
  try {
    const [{ result: toggled }] = await chrome.scripting.executeScript({
      target,
      func: () => {
        const yohaku = globalThis.__yohaku;
        if (!yohaku?.toggle) return false;
        yohaku.toggle();
        return true;
      },
    });
    if (!toggled) await inject(target);
    await flag(tab.id, false);
  } catch {
    // chrome:// pages, the Web Store and the PDF viewer do not allow injection.
    await flag(tab.id, true).catch(() => {});
  }
});

async function inject(target) {
  const css = await loadCss();
  await chrome.scripting.executeScript({
    target,
    func: (text) => {
      globalThis.__yohakuBoot = { css: text };
    },
    args: [css],
  });
  await chrome.scripting.executeScript({ target, files: SCRIPTS });
}
