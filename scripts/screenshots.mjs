/*
 * Renders the editor in every state that matters and saves a screenshot of
 * each, for the visual check in DESIGN.md.
 *
 *   npm run screenshots                 2x, Japanese UI, into screenshots/
 *   node scripts/screenshots.mjs --dpr 1 --locale en-US --out some/dir
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, centre, dragHandle, launch, serve, ui } from '../tests/e2e/helpers.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const dpr = Number(arg('dpr', 2));
const locale = arg('locale', 'ja-JP');
const out = arg('out', join(ROOT, 'screenshots'));
mkdirSync(out, { recursive: true });

const DESKTOP = { width: 1280, height: 800 };
const SMALL = { width: 400, height: 760 };

const server = await serve();
const browser = await launch({ viewport: DESKTOP, locale, deviceScaleFactor: dpr });
const { page } = browser;
const u = ui(page);

async function open() {
  await page.goto(`${server.origin}/demo.html`);
  await browser.clickAction();
  await u.panel.waitFor();
}

async function clickCorner(selector, index = 0, dx = 6, dy = 6) {
  // A click away from the selection only clears it, so clear first.
  // The first Escape may only leave a field in the panel.
  for (let i = 0; i < 2; i += 1) {
    if ((await u.root.locator('.yk-selection__name[data-empty]').count()) > 0) break;
    await page.keyboard.press('Escape');
    await page.waitForTimeout(50);
  }
  const box = await page.locator(selector).nth(index).boundingBox();
  await page.mouse.click(box.x + dx, box.y + dy);
  await page.waitForTimeout(80);
}

async function shot(name) {
  await page.waitForTimeout(120);
  await page.screenshot({ path: join(out, `${name}.png`) });
  console.log(`${name}.png`);
}

try {
  // 1. Just opened: nothing selected, hovering a card.
  await open();
  const card = await page.locator('.card').first().boundingBox();
  await page.mouse.move(card.x + 6, card.y + 6);
  await shot('01-hover');

  // 2. A card selected: strips, handles with values, panel filled in.
  await clickCorner('.card');
  await page.mouse.move(card.x + card.width / 2, card.y + card.height + 60);
  await shot('02-selected');

  // 3. Mid-drag on padding-top with Alt held (both sides highlight).
  await dragHandle(page, u.handle('padding', 'top'), 0, 14, { release: false, modifiers: ['Alt'] });
  await shot('03-dragging');
  await page.mouse.up();
  await page.keyboard.up('Alt');

  // 4. Several edits: the change list and the copy button.
  await u.field('margin-bottom').fill('24');
  await u.field('margin-bottom').press('Enter');
  await clickCorner('#hero', 0, 4, 4);
  await u.field('padding-top').fill('48');
  await u.field('padding-top').press('Alt+Enter');
  await clickCorner('.cards', 0, 5, 5);
  await u.field('column-gap').fill('24');
  await u.field('column-gap').press('Enter');
  await u.field('column-gap').press('Escape');
  await page.mouse.move(640, 600);
  await shot('04-changes');

  // 5. Copied.
  await browser.context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
  await u.action('copy').click();
  await shot('05-copied');

  // 6. Shortcuts open.
  await u.action('help').click();
  await shot('06-shortcuts');
  await u.action('help').click();

  // 7. Alt + hover: distance from the selected card to its neighbour.
  await clickCorner('.card');
  const second = await page.locator('.card').nth(1).boundingBox();
  await page.keyboard.down('Alt');
  await page.mouse.move(second.x + 6, second.y + 6);
  await shot('07-measure');
  await page.keyboard.up('Alt');

  // 8. A full-bleed element at the top of the page: handles stay on screen.
  await clickCorner('.site-header', 0, 400, 6);
  await page.mouse.move(640, 500);
  await shot('08-full-bleed');

  // 9. A dark section: the overlays still read.
  await page.locator('.night').scrollIntoViewIfNeeded();
  await clickCorner('.night-inner > div');
  await page.mouse.move(200, 200);
  await shot('09-dark-page');

  // 10. Panel collapsed.
  await u.action('collapse').click();
  await shot('10-collapsed');
  await u.action('collapse').click();

  // 11–12. Small window (Fluent "small", 320–479px): the panel docks as a bottom sheet.
  await page.setViewportSize(SMALL);
  await open();
  // The sheet covers the lower half, so bring the card into the upper half first.
  await page.locator('.card').first().evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 96));
  await clickCorner('.card');
  await page.mouse.move(200, 40);
  await shot('11-small-selected');
  await u.field('padding-left').fill('16');
  await u.field('padding-left').press('Alt+Enter');
  await u.changes.first().waitFor({ state: 'attached' });
  await u.panel.locator('.yk-panel__body').evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await shot('12-small-changes');

  // 13. The narrowest supported window, 320px.
  await page.setViewportSize({ width: 320, height: 640 });
  await page.waitForTimeout(80);
  await u.panel.locator('.yk-panel__body').evaluate((el) => el.scrollTo(0, 0));
  await shot('13-320');
} finally {
  await browser.close();
  await server.close();
}
