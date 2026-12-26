/*
 * Shared setup for the browser tests and the screenshot script: a static
 * server for the fixtures and a Chromium that has the extension loaded.
 */
import { createServer } from 'node:http';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const EXTENSION = join(ROOT, 'extension');
const FIXTURES = join(ROOT, 'tests/fixtures');

const STRICT_CSP = "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'none'; require-trusted-types-for 'script'";

/** Serves tests/fixtures. `/strict.html` is the demo page behind a strict CSP. */
export async function serve() {
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    const file = path === '/strict.html' || path === '/' ? 'demo.html' : path.slice(1);
    try {
      const body = readFileSync(join(FIXTURES, file));
      const headers = { 'content-type': 'text/html; charset=utf-8' };
      if (path === '/strict.html') headers['content-security-policy'] = STRICT_CSP;
      res.writeHead(200, headers).end(body);
    } catch {
      res.writeHead(404).end('not found');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

/**
 * Launches Chromium with a copy of the extension.
 *
 * The copy gets host permissions. In real use the permission comes from
 * `activeTab` when the person clicks the toolbar button, and a script cannot
 * perform that click, so the tests grant access up front and then fire the
 * same `action.onClicked` event the click would.
 */
export async function launch({ viewport = { width: 1280, height: 800 }, locale = 'en-US', deviceScaleFactor = 1 } = {}) {
  const extensionDir = mkdtempSync(join(tmpdir(), 'yohaku-ext-'));
  const profileDir = mkdtempSync(join(tmpdir(), 'yohaku-profile-'));
  cpSync(EXTENSION, extensionDir, { recursive: true });
  const manifestPath = join(extensionDir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.host_permissions = ['<all_urls>'];
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  const lang = locale.split('-')[0];
  const context = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    viewport,
    deviceScaleFactor,
    locale,
    env: { ...process.env, LANGUAGE: lang, LANG: `${locale.replace('-', '_')}.UTF-8` },
    args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`, `--lang=${lang}`],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const page = context.pages()[0] ?? (await context.newPage());

  return {
    context,
    page,
    worker,
    /** What a click on the toolbar button does. */
    async clickAction() {
      await worker.evaluate(async (url) => {
        const [tab] = await chrome.tabs.query({ url });
        chrome.action.onClicked.dispatch(tab);
      }, page.url());
    },
    async badge() {
      return worker.evaluate(async (url) => {
        const [tab] = await chrome.tabs.query({ url });
        return chrome.action.getBadgeText({ tabId: tab.id });
      }, page.url());
    },
    async close() {
      await context.close();
      rmSync(extensionDir, { recursive: true, force: true });
      rmSync(profileDir, { recursive: true, force: true });
    },
  };
}

/** Locators for the editor UI. Playwright's CSS engine pierces the open shadow root. */
export function ui(page) {
  const root = page.locator('yohaku-root');
  return {
    root,
    panel: root.locator('.yk-panel'),
    field: (prop) => root.locator(`.yk-field[data-prop="${prop}"]`),
    handle: (kind, side) => root.locator(`.yk-handle[data-kind="${kind}"][data-side="${side}"]`),
    action: (name) => root.locator(`[data-action="${name}"]`),
    name: root.locator('.yk-selection__name'),
    hoverTag: root.locator('.yk-layer--hover .yk-tag'),
    selectionTag: root.locator('.yk-layer--selection .yk-tag'),
    changes: root.locator('.yk-change'),
    step: (n) => root.locator(`.yk-segment__option[data-step="${n}"]`),
    layers: root.locator('.yk-layers'),
    layerRow: (label) => root.locator('.yk-layer-row', { has: page.getByRole('button', { name: label, exact: true }) }),
    guides: root.locator('.yk-guide:not([hidden])'),
    otherOutlines: root.locator('.yk-layer--others .yk-outline:not([hidden])'),
    measureValues: root.locator('.yk-measure-value:not([hidden])'),
  };
}

export async function centre(locator) {
  const box = await locator.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Press on a handle, move by (dx, dy) in small steps, and optionally release. */
export async function dragHandle(page, handle, dx, dy, { release = true, modifiers = [] } = {}) {
  const from = await centre(handle);
  for (const key of modifiers) await page.keyboard.down(key);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 6 });
  if (release) {
    await page.mouse.up();
    for (const key of modifiers) await page.keyboard.up(key);
  }
}

export const computed = (page, selector, prop) =>
  page.evaluate(([s, p]) => getComputedStyle(document.querySelector(s)).getPropertyValue(p), [selector, prop]);
