/*
 * Browser tests. Each one loads the real extension into Chromium, fires the
 * toolbar action on the demo page, and drives the editor with real mouse and
 * keyboard input.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { centre, computed, dragHandle, launch, serve, ui } from './helpers.mjs';

const CARD = '.card:nth-of-type(1)';

let server;
let browser;
let page;
let u;

/** Polls until `read()` returns `expected`; the overlays repaint on the next frame. */
async function eventually(read, expected, message) {
  const deadline = Date.now() + 3000;
  let actual;
  do {
    actual = await read();
    try {
      assert.deepEqual(actual, expected);
      return;
    } catch {
      await page.waitForTimeout(30);
    }
  } while (Date.now() < deadline);
  assert.deepEqual(actual, expected, message);
}

/** Opens the editor. Most tests work on the page alone, so the layers panel starts closed. */
async function open(path = '/demo.html', { layers = false } = {}) {
  await page.goto(server.origin + path);
  await browser.clickAction();
  await u.panel.waitFor();
  if ((await u.action('layers').getAttribute('aria-pressed')) !== String(layers)) await u.action('layers').click();
}

/** Drop the selection, so that the next click on the page selects. */
async function clear() {
  // The first Escape may only leave a field in the panel.
  for (let i = 0; i < 2; i += 1) {
    if ((await u.root.locator('.yk-selection__name[data-empty]').count()) > 0) return;
    await page.keyboard.press('Escape');
    await page.waitForTimeout(50);
  }
}

/** Select a card by its own padding area (its top-left corner), not its text. */
async function selectCard(index = 0) {
  await clear();
  const box = await page.locator('.card').nth(index).boundingBox();
  // Ctrl + click goes straight to the element under the pointer, whatever layer it is in.
  await page.keyboard.down('Control');
  await page.mouse.click(box.x + 6, box.y + 6);
  await page.keyboard.up('Control');
  await eventually(() => u.name.textContent(), 'article.card');
}

describe('Yohaku', () => {
  before(async () => {
    server = await serve();
    browser = await launch();
    page = browser.page;
    u = ui(page);
    await browser.context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
  });

  after(async () => {
    await browser?.close();
    await server?.close();
  });

  beforeEach(async () => {
    // A test that failed half way must not leave a key or the button held for the next one.
    for (const key of ['Shift', 'Control', 'Alt']) await page.keyboard.up(key);
    await page.mouse.up();
    await page.setViewportSize({ width: 1280, height: 800 });
    await open();
  });

  test('the toolbar action opens the panel; the badge stays empty', async () => {
    assert.equal(await u.panel.isVisible(), true);
    assert.equal((await u.panel.boundingBox()).width, 320);
    assert.equal(await u.name.textContent(), 'Click an element to select it');
    // The badge is for the exception (a page the editor cannot run on), not for "on".
    assert.equal(await browser.badge(), '');
  });

  test('on a page that cannot be edited, the toolbar button shows "!" and says why', async () => {
    const restricted = await browser.context.newPage();
    try {
      await restricted.goto('chrome://version/');
      await restricted.bringToFront();
      const read = () =>
        browser.worker.evaluate(async () => {
          const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
          return [await chrome.action.getBadgeText({ tabId: tab.id }), await chrome.action.getTitle({ tabId: tab.id })];
        });
      await browser.worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        chrome.action.onClicked.dispatch(tab);
      });
      await eventually(read, ['!', "Can't run on this page. Open another web page."]);
    } finally {
      await restricted.close();
      await page.bringToFront();
    }
  });

  test('hovering outlines an element and labels it with its size', async () => {
    const box = await page.locator('.card').first().boundingBox();
    await page.mouse.move(box.x + 6, box.y + 6);
    await u.hoverTag.waitFor();
    // The outline shows what a click would select: the layer at the depth being worked at.
    assert.match(await u.hoverTag.textContent(), /^section#beans\.cards/);
    // With Ctrl held it is the innermost element.
    await page.keyboard.down('Control');
    await page.mouse.move(box.x + 8, box.y + 8);
    await eventually(async () => /^article\.card/.test(await u.hoverTag.textContent()), true);
    await page.keyboard.up('Control');
    assert.match(await u.hoverTag.textContent(), new RegExp(`${Math.round(box.width * 10) / 10} × `));
  });

  test('clicking selects the element and fills in its computed spacing', async () => {
    await selectCard();
    assert.equal(await u.field('padding-top').inputValue(), '18');
    assert.equal(await u.field('padding-right').inputValue(), '22');
    assert.equal(await u.field('margin-bottom').inputValue(), '13');
    assert.equal(await u.field('margin-top').inputValue(), '0');
  });

  test('picking does not trigger the page: a link click selects instead of navigating', async () => {
    const before = page.url();
    await page.locator('#away').click();
    await eventually(() => u.name.textContent(), 'header.site-header');
    assert.equal(page.url(), before);
  });

  test('typing a value and pressing Enter applies it', async () => {
    await selectCard();
    await u.field('padding-top').fill('24');
    await u.field('padding-top').press('Enter');
    assert.equal(await computed(page, CARD, 'padding-top'), '24px');
    assert.equal(await computed(page, CARD, 'padding-bottom'), '18px');
    await eventually(() => u.changes.count(), 1);
    assert.match(await u.changes.first().textContent(), /padding-top.*18 → 24/);
  });

  test('a value that is not a length is rejected and the field goes back', async () => {
    await selectCard();
    await u.field('padding-top').fill('wide');
    await u.field('padding-top').press('Enter');
    assert.equal(await u.field('padding-top').getAttribute('aria-invalid'), 'true');
    assert.equal(await computed(page, CARD, 'padding-top'), '18px');
    await u.field('padding-left').focus();
    assert.equal(await u.field('padding-top').inputValue(), '18');
    assert.equal(await u.changes.count(), 0);
  });

  test('padding cannot be negative, margin can', async () => {
    await selectCard();
    await u.field('padding-top').fill('-4');
    await u.field('padding-top').press('Enter');
    assert.equal(await computed(page, CARD, 'padding-top'), '18px');
    await u.field('margin-top').fill('-4');
    await u.field('margin-top').press('Enter');
    assert.equal(await computed(page, CARD, 'margin-top'), '-4px');
  });

  test('arrow keys step along the 4px grid, and Shift steps by 1px', async () => {
    await selectCard();
    await u.field('padding-top').focus();
    await page.keyboard.press('ArrowUp');
    assert.equal(await computed(page, CARD, 'padding-top'), '20px');
    await page.keyboard.press('ArrowUp');
    assert.equal(await computed(page, CARD, 'padding-top'), '24px');
    await page.keyboard.press('ArrowDown');
    assert.equal(await computed(page, CARD, 'padding-top'), '20px');
    await page.keyboard.press('Shift+ArrowUp');
    assert.equal(await computed(page, CARD, 'padding-top'), '21px');
    await eventually(() => u.field('padding-top').inputValue(), '21');
  });

  test('Alt + Enter applies a value to the opposite side, Alt + Shift + Enter to all four', async () => {
    await selectCard();
    await u.field('padding-left').fill('32');
    await u.field('padding-left').press('Alt+Enter');
    assert.equal(await computed(page, CARD, 'padding-left'), '32px');
    assert.equal(await computed(page, CARD, 'padding-right'), '32px');
    assert.equal(await computed(page, CARD, 'padding-top'), '18px');
    await u.field('margin-top').fill('8');
    await u.field('margin-top').press('Alt+Shift+Enter');
    for (const side of ['top', 'right', 'bottom', 'left']) assert.equal(await computed(page, CARD, `margin-${side}`), '8px');
  });

  test('dragging a padding handle into the element grows it, snapped to 4px', async () => {
    await selectCard();
    await dragHandle(page, u.handle('padding', 'top'), 0, 9);
    assert.equal(await computed(page, CARD, 'padding-top'), '28px');
    await eventually(() => u.field('padding-top').inputValue(), '28');
    await eventually(() => u.changes.count(), 1);
  });

  test('dragging a margin handle away from the element grows it', async () => {
    await selectCard();
    await dragHandle(page, u.handle('margin', 'bottom'), 0, 12);
    assert.equal(await computed(page, CARD, 'margin-bottom'), '24px');
  });

  test('Shift + drag moves in 1px steps', async () => {
    await selectCard();
    await dragHandle(page, u.handle('padding', 'left'), 9, 0, { modifiers: ['Shift'] });
    assert.equal(await computed(page, CARD, 'padding-left'), '31px');
  });

  test('Alt + drag changes the opposite side too', async () => {
    await selectCard();
    await dragHandle(page, u.handle('padding', 'left'), 10, 0, { modifiers: ['Alt'] });
    assert.equal(await computed(page, CARD, 'padding-left'), '32px');
    assert.equal(await computed(page, CARD, 'padding-right'), '32px');
    assert.equal(await computed(page, CARD, 'padding-top'), '18px');
  });

  test('a page transition does not slow a drag, and comes back afterwards', async () => {
    const box = await page.locator('.cta').boundingBox();
    await clear();
    await page.keyboard.down('Control');
    await page.mouse.click(box.x + 3, box.y + box.height / 2);
    await page.keyboard.up('Control');
    await eventually(() => u.name.textContent(), 'button.cta');
    await dragHandle(page, u.handle('padding', 'left'), 14, 0, { release: false });
    assert.equal(await computed(page, '.cta', 'padding-left'), '40px');
    await page.mouse.up();
    assert.equal(await page.evaluate(() => document.querySelector('.cta').style.transition), '');
    assert.equal(await computed(page, '.cta', 'transition-duration'), '0.3s');
  });

  test('a drag on a scaled element follows the pointer', async () => {
    const box = await page.locator('.scaled').boundingBox();
    await clear();
    await page.keyboard.down('Control');
    await page.mouse.click(box.x + 4, box.y + 4);
    await page.keyboard.up('Control');
    await eventually(() => u.name.textContent(), 'div.scaled');
    // scale(1.5): 30 screen px is 20 CSS px. 16 + 20 = 36.
    await dragHandle(page, u.handle('padding', 'left'), 30, 0);
    assert.equal(await computed(page, '.scaled', 'padding-left'), '36px');
  });

  test('clicking a handle without dragging focuses its field', async () => {
    await selectCard();
    const at = await centre(u.handle('margin', 'bottom'));
    await page.mouse.click(at.x, at.y);
    assert.equal(await u.field('margin-bottom').evaluate((el) => el.getRootNode().activeElement === el), true);
    assert.equal(await u.changes.count(), 0);
  });

  test('a drag is one undo step; undo and redo work from the keyboard and the panel', async () => {
    await selectCard();
    await dragHandle(page, u.handle('padding', 'top'), 0, 9);
    await dragHandle(page, u.handle('margin', 'bottom'), 0, 12);
    await page.keyboard.press('Control+z');
    assert.equal(await computed(page, CARD, 'margin-bottom'), '13px');
    assert.equal(await computed(page, CARD, 'padding-top'), '28px');
    await page.keyboard.press('Control+Shift+z');
    assert.equal(await computed(page, CARD, 'margin-bottom'), '24px');
    await u.action('undo').click();
    await u.action('undo').click();
    assert.equal(await computed(page, CARD, 'padding-top'), '18px');
    await eventually(() => u.changes.count(), 0);
    assert.equal(await u.action('undo').isDisabled(), true);
    await u.action('redo').click();
    assert.equal(await computed(page, CARD, 'padding-top'), '28px');
  });

  test('repeated arrow presses collapse into one undo step', async () => {
    await selectCard();
    await u.field('padding-top').focus();
    for (let i = 0; i < 3; i += 1) await page.keyboard.press('ArrowUp');
    assert.equal(await computed(page, CARD, 'padding-top'), '28px');
    await u.action('undo').click();
    assert.equal(await computed(page, CARD, 'padding-top'), '18px');
  });

  test('reset puts the element back exactly as the page had it', async () => {
    await selectCard();
    await dragHandle(page, u.handle('padding', 'top'), 0, 9);
    await selectCard(1);
    await u.field('margin-top').fill('12');
    await u.field('margin-top').press('Enter');
    await eventually(() => u.changes.count(), 2);

    await u.changes.first().locator('[data-action="reset-item"]').click();
    await eventually(() => u.changes.count(), 1);
    assert.equal(await page.evaluate((s) => document.querySelector(s).getAttribute('style') || '', CARD), '');

    await u.action('reset-all').click();
    await eventually(() => u.changes.count(), 0);
    assert.equal(await computed(page, '.card:nth-of-type(2)', 'margin-top'), '0px');
    await u.action('undo').click();
    assert.equal(await computed(page, '.card:nth-of-type(2)', 'margin-top'), '12px');
  });

  test('Copy CSS puts a stylesheet with selectors and old values on the clipboard', async () => {
    await selectCard();
    await u.field('padding-top').fill('24');
    await u.field('padding-top').press('Enter');
    const hero = await page.locator('#hero').boundingBox();
    await clear();
    await page.keyboard.down('Control');
    await page.mouse.click(hero.x + 4, hero.y + 4);
    await page.keyboard.up('Control');
    await eventually(() => u.name.textContent(), 'section#hero');
    await u.field('margin-bottom').fill('16');
    await u.field('margin-bottom').press('Enter');

    await u.action('copy').click();
    await eventually(() => u.action('copy').textContent(), 'Copied');
    const css = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(
      css,
      ['#beans > article.card:nth-of-type(1) {', '  padding-top: 24px; /* 18px */', '}', '', '#hero {', '  margin-bottom: 16px; /* 0px */', '}'].join('\n'),
    );
    // Each exported selector matches exactly the element that was edited.
    assert.equal(await page.evaluate(() => document.querySelectorAll('#beans > article.card:nth-of-type(1)').length), 1);
  });

  test('gap is editable on flex and grid containers only', async () => {
    await selectCard();
    assert.equal(await u.field('row-gap').isDisabled(), true);
    const cards = await page.locator('.cards').boundingBox();
    await clear();
    await page.keyboard.down('Control');
    await page.mouse.click(cards.x + 5, cards.y + 5);
    await page.keyboard.up('Control');
    await eventually(() => u.name.textContent(), 'section#beans.cards');
    assert.equal(await u.field('column-gap').isDisabled(), false);
    assert.equal(await u.field('column-gap').inputValue(), '20');
    await u.field('column-gap').fill('32');
    await u.field('column-gap').press('Enter');
    assert.equal(await computed(page, '.cards', 'column-gap'), '32px');
  });

  test('the step control changes the snap', async () => {
    await selectCard();
    await u.step(8).click();
    assert.equal(await u.step(8).getAttribute('aria-checked'), 'true');
    await dragHandle(page, u.handle('padding', 'top'), 0, 9);
    assert.equal(await computed(page, CARD, 'padding-top'), '24px');
    await u.step(1).click();
    await dragHandle(page, u.handle('padding', 'top'), 0, 3);
    assert.equal(await computed(page, CARD, 'padding-top'), '27px');
    await u.step(4).click();
  });

  test('Enter, Shift + Enter and Tab walk the element tree', async () => {
    await selectCard();
    await page.keyboard.press('Enter');
    await eventually(() => u.name.textContent(), 'h2');
    await page.keyboard.press('Tab');
    await eventually(() => u.name.textContent(), 'p');
    await page.keyboard.press('Shift+Tab');
    await eventually(() => u.name.textContent(), 'h2');
    await page.keyboard.press('Shift+Enter');
    await eventually(() => u.name.textContent(), 'article.card');
    await page.keyboard.press('Shift+Enter');
    await eventually(() => u.name.textContent(), 'section#beans.cards');
    await u.action('parent').click();
    await eventually(() => u.name.textContent(), 'body');
    assert.equal(await u.action('parent').isDisabled(), true);
  });

  test('M and P jump to the margin and padding fields', async () => {
    await selectCard();
    await page.keyboard.press('p');
    await page.keyboard.type('40');
    await page.keyboard.press('Enter');
    assert.equal(await computed(page, CARD, 'padding-top'), '40px');
    await page.keyboard.press('Escape');
    await page.keyboard.press('m');
    await page.keyboard.type('12');
    await page.keyboard.press('Tab');
    assert.equal(await computed(page, CARD, 'margin-top'), '12px');
    assert.equal(await u.field('margin-right').evaluate((el) => el.getRootNode().activeElement === el), true);
  });

  test('Alt + hover measures the distance from the selection', async () => {
    await selectCard();
    const second = await page.locator('.card').nth(1).boundingBox();
    await page.keyboard.down('Alt');
    await page.mouse.move(second.x + 6, second.y + 6);
    await eventually(() => u.measureValues.allTextContents(), ['20']);
    await page.keyboard.up('Alt');
    await eventually(() => u.measureValues.count(), 0);
  });

  test('Escape deselects, then closes; the action reopens with the changes kept', async () => {
    await selectCard();
    await u.field('padding-top').fill('24');
    await u.field('padding-top').press('Enter');
    await u.field('padding-top').press('Escape');
    await page.keyboard.press('Escape');
    await eventually(() => u.name.textContent(), 'Click an element to select it');
    await page.keyboard.press('Escape');
    await eventually(() => u.root.count(), 0);
    await eventually(() => browser.badge(), '');
    assert.equal(await computed(page, CARD, 'padding-top'), '24px');

    // Closed: the page gets its clicks back.
    await page.locator('#away').click();
    await page.waitForURL('**/other.html');
    await page.goBack();
    await browser.clickAction();
    await u.panel.waitFor();
  });

  test('closing and reopening keeps the change list', async () => {
    await selectCard();
    await u.field('padding-top').fill('24');
    await u.field('padding-top').press('Enter');
    await u.action('close').click();
    await eventually(() => u.root.count(), 0);
    await browser.clickAction();
    await u.panel.waitFor();
    await eventually(() => u.changes.count(), 1);
  });

  test('with picking off, the page works normally and the selection stays editable', async () => {
    await selectCard();
    await u.action('pick').click();
    assert.equal(await u.action('pick').getAttribute('aria-pressed'), 'false');
    await page.locator('.site-header a[href="#story"]').click();
    assert.match(page.url(), /#story$/);
    await eventually(() => u.name.textContent(), 'article.card');
    await u.field('padding-top').fill('24');
    await u.field('padding-top').press('Enter');
    assert.equal(await computed(page, CARD, 'padding-top'), '24px');
  });

  test('the panel can be collapsed, shows shortcuts, and can be dragged by its header', async () => {
    await u.action('help').click();
    assert.equal(await u.root.locator('.yk-keys').isVisible(), true);
    assert.equal(await u.root.locator('.yk-keys dt').count(), 15);
    assert.equal(await u.root.locator('.yk-keys dd').first().textContent(), 'Change a value');
    assert.doesNotMatch(await u.panel.textContent(), /\[object/);
    await u.action('collapse').click();
    assert.equal(await u.root.locator('.yk-panel__body').isVisible(), false);
    await u.action('collapse').click();

    const before = await u.panel.boundingBox();
    await page.mouse.move(before.x + 80, before.y + 20);
    await page.mouse.down();
    await page.mouse.move(before.x - 320, before.y + 120, { steps: 5 });
    await page.mouse.up();
    const after = await u.panel.boundingBox();
    assert.equal(after.x, before.x - 400);
    assert.equal(after.y, before.y + 100);
  });

  test('page CSS does not reach the panel, and the panel adds nothing to the page', async () => {
    // The fixture sets `button { font-size: 19px; text-transform: uppercase }` and `input { border: 3px solid crimson; width: 100% }`.
    await selectCard();
    const field = await u.field('padding-top').evaluate((el) => {
      const cs = getComputedStyle(el);
      return [cs.width, cs.borderTopWidth, cs.fontSize];
    });
    assert.deepEqual(field, ['40px', '0px', '12px']);
    const button = await u.action('copy').evaluate((el) => {
      const cs = getComputedStyle(el);
      return [cs.fontSize, cs.textTransform, cs.height];
    });
    assert.deepEqual(button, ['14px', 'none', '32px']);
    assert.equal(await page.evaluate(() => document.querySelectorAll('style, link[rel=stylesheet]').length), 1);
  });

  test('works on a page with a strict Content Security Policy and Trusted Types', async () => {
    await open('/strict.html');
    assert.equal((await u.panel.boundingBox()).width, 320);
    await selectCard();
    await dragHandle(page, u.handle('padding', 'top'), 0, 9);
    assert.equal(await computed(page, CARD, 'padding-top'), '28px');
    await eventually(() => u.changes.count(), 1);
  });

  test('on a narrow viewport the panel docks to the bottom edge', async () => {
    await page.setViewportSize({ width: 400, height: 720 });
    await page.waitForTimeout(50);
    const box = await u.panel.boundingBox();
    assert.equal(box.x, 0);
    assert.equal(box.width, 400);
    assert.equal(box.y + box.height, 720);
    assert.ok(box.height <= 360, `sheet is ${box.height}px tall`);
    // Nothing inside the sheet is wider than the sheet.
    const overflow = await u.panel.evaluate((el) => Array.from(el.querySelectorAll('*')).filter((n) => n.getBoundingClientRect().right > el.getBoundingClientRect().right + 0.5).length);
    assert.equal(overflow, 0);
  });

  // DESIGN.md, "UIのきまり" ------------------------------------------------

  test('nothing in the panel moves when an element is selected, edited or copied', async () => {
    const places = async () => {
      const out = {};
      for (const [name, locator] of Object.entries({
        name: u.name,
        diagram: u.root.locator('.yk-box--margin'),
        gap: u.field('row-gap'),
        step: u.step(4),
        copy: u.action('copy'),
        undo: u.action('undo'),
        panelTop: u.root.locator('.yk-panel__header'),
      })) {
        const box = await locator.boundingBox();
        out[name] = [box.x, box.y, box.width, box.height];
      }
      return out;
    };
    const empty = await places();

    await selectCard();
    assert.deepEqual(await places(), empty, 'selecting an element moved something');

    for (const [prop, value] of [['padding-top', '24'], ['margin-bottom', '20'], ['padding-left', '16']]) {
      await u.field(prop).fill(value);
      await u.field(prop).press('Enter');
    }
    await clear();
    await page.keyboard.down('Control');
    await page.locator('#hero').click({ position: { x: 4, y: 4 } });
    await page.keyboard.up('Control');
    await eventually(() => u.name.textContent(), 'section#hero');
    await u.field('padding-top').fill('48');
    await u.field('padding-top').press('Enter');
    await eventually(() => u.changes.count(), 2);
    assert.deepEqual(await places(), empty, 'the change list moved something');

    await u.action('copy').click();
    await eventually(() => u.action('copy').textContent(), 'Copied');
    assert.deepEqual(await places(), empty, 'the "Copied" label moved something');
  });

  test('with no changes there is no placeholder text, no counter and nothing to copy', async () => {
    assert.equal(await u.root.locator('.yk-changes').isVisible(), false);
    assert.equal(await u.action('copy').isDisabled(), true);
    assert.equal(await u.action('undo').isDisabled(), true);
    assert.equal(await u.action('reset-all').isDisabled(), true);
    // Everything the panel says before anything is selected.
    assert.deepEqual(
      (await u.panel.innerText()).split('\n').map((line) => line.trim()).filter(Boolean),
      ['Yohaku', 'Click an element to select it', 'margin', 'padding', 'gap', 'row', 'col', 'Position', 'Step', '1', '4', '8', 'Copy CSS'],
    );
  });

  test('a click anywhere on a change row selects that element', async () => {
    await selectCard();
    await u.field('padding-top').fill('24');
    await u.field('padding-top').press('Enter');
    await clear();
    await page.keyboard.down('Control');
    await page.locator('#hero').click({ position: { x: 4, y: 4 } });
    await page.keyboard.up('Control');
    await eventually(() => u.name.textContent(), 'section#hero');

    const row = await u.changes.first().boundingBox();
    const reset = await u.changes.first().locator('[data-action="reset-item"]').boundingBox();
    // The row's bottom-right corner: outside the label text, below the reset button.
    await page.mouse.click(row.x + row.width - 3, row.y + row.height - 3);
    await eventually(() => u.name.textContent(), 'article.card');
    // Its left edge, in the row's own padding.
    await clear();
    await page.keyboard.down('Control');
    await page.locator('#hero').click({ position: { x: 4, y: 4 } });
    await page.keyboard.up('Control');
    await eventually(() => u.name.textContent(), 'section#hero');
    await page.mouse.click(row.x + 2, row.y + 2);
    await eventually(() => u.name.textContent(), 'article.card');

    // The reset button inside the row still resets, and only resets.
    assert.ok(reset.x + reset.width <= row.x + row.width && reset.y >= row.y, 'reset button sits inside the row');
    await page.mouse.click(reset.x + reset.width / 2, reset.y + reset.height / 2);
    await eventually(() => u.changes.count(), 0);
    assert.equal(await computed(page, CARD, 'padding-top'), '18px');
  });

  test('gap fields are off for a block element, and the row says why on hover', async () => {
    await selectCard();
    assert.equal(await u.field('row-gap').isDisabled(), true);
    assert.equal(await u.root.locator('.yk-row[aria-label="gap"]').getAttribute('title'), 'gap applies to flex and grid elements only');
    await clear();
    await page.keyboard.down('Control');
    await page.locator('.cards').click({ position: { x: 5, y: 5 } });
    await page.keyboard.up('Control');
    await eventually(() => u.field('column-gap').isDisabled(), false);
    assert.equal(await u.root.locator('.yk-row[aria-label="gap"]').getAttribute('title'), '');
  });

  test('the hover label gives way when it would cover the selection label', async () => {
    await page.setViewportSize({ width: 400, height: 760 });
    await page.locator('.card').first().evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 96));
    await selectCard();
    // #hero ends just above the card, so its label lands where the card's label is.
    await page.mouse.move(200, 40);
    await eventually(() => u.root.locator('.yk-layer--hover .yk-outline').isVisible(), true);
    const hits = async () => {
      const a = await u.selectionTag.boundingBox();
      const b = await u.hoverTag.boundingBox();
      return !!b && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
    };
    await eventually(hits, false);
    // Hovering something else brings the hover label back.
    const second = await page.locator('.card').nth(1).boundingBox();
    await page.mouse.move(second.x + 6, second.y + 6);
    await eventually(() => u.hoverTag.isVisible(), true);
  });

  test('a click away from the selection clears everything; the next click selects', async () => {
    await selectCard();
    const second = await page.locator('.card').nth(1).boundingBox();
    await page.mouse.click(second.x + 6, second.y + 6);
    await eventually(() => u.name.getAttribute('data-empty'), '');
    await eventually(() => u.root.locator('.yk-outline:visible, .yk-tag:visible').count(), 0);
    // A tremble of the pointer does not bring the hover outline back; moving on does.
    await page.mouse.move(second.x + 7, second.y + 7);
    await page.waitForTimeout(100);
    assert.equal(await u.root.locator('.yk-outline:visible, .yk-tag:visible').count(), 0);
    await page.mouse.move(second.x + 30, second.y + 6);
    await eventually(() => u.hoverTag.isVisible(), true);
    // The next click selects at the depth of the last selection: the other card, not its section.
    await page.mouse.click(second.x + 6, second.y + 6);
    await eventually(() => u.name.textContent(), 'article.card');
    await eventually(() => u.selectionTag.isVisible(), true);
    assert.equal(await u.changes.count(), 0);
  });

  test('dragging the selected element moves it with translate, in steps, as one undo step', async () => {
    await selectCard();
    const before = await page.locator('.card').first().boundingBox();
    await page.mouse.move(before.x + 6, before.y + 6);
    await page.mouse.down();
    await page.mouse.move(before.x + 6 + 21, before.y + 6 + 41, { steps: 5 });
    await eventually(() => computed(page, CARD, 'translate'), '20px 40px');
    await page.mouse.up();
    const after = await page.locator('.card').first().boundingBox();
    assert.deepEqual([after.x - before.x, after.y - before.y], [20, 40]);
    // The neighbour did not move: translate leaves the layout alone.
    assert.equal((await page.locator('.card').nth(1).boundingBox()).x > after.x, true);
    await eventually(() => u.name.textContent(), 'article.card');
    await eventually(async () => (await u.changes.first().innerText()).replace(/\s+/g, ' '), 'article.card translate none → 20px 40px');
    await u.action('copy').click();
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /translate: 20px 40px; \/\* none \*\//);
    await page.keyboard.press('Control+z');
    await eventually(() => computed(page, CARD, 'translate'), 'none');
    await eventually(() => u.changes.count(), 0);
  });

  test('arrow keys move the selection by the step', async () => {
    await selectCard();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowDown');
    await eventually(() => computed(page, CARD, 'translate'), '8px 4px');
    await page.keyboard.press('Shift+ArrowLeft');
    await eventually(() => computed(page, CARD, 'translate'), '7px 4px');
    await page.keyboard.press('Control+z');
    await eventually(() => computed(page, CARD, 'translate'), 'none');
  });

  test('layers: a click selects at the working depth, a double click goes one layer down', async () => {
    const title = page.locator('.card h2').first();
    await title.click();
    await eventually(() => u.name.textContent(), 'section#beans.cards');
    await title.dblclick();
    await eventually(() => u.name.textContent(), 'article.card');
    // A single click inside the selection keeps it, so that it can be dragged.
    await title.click();
    await page.waitForTimeout(100);
    assert.equal(await u.name.textContent(), 'article.card');
    await title.dblclick();
    await eventually(() => u.name.textContent(), 'h2');
    // Nothing below a heading: another double click stays put.
    await title.dblclick();
    await page.waitForTimeout(100);
    assert.equal(await u.name.textContent(), 'h2');

    // A click in the next card: clear, then select that card (the nearest layer we were in that holds it).
    const next = page.locator('.card h2').nth(1);
    await next.click();
    await eventually(() => u.name.getAttribute('data-empty'), '');
    await next.click();
    await eventually(() => u.name.textContent(), 'article.card');
    // A double click away from the selection clears, then selects; it does not also dive in.
    await title.dblclick();
    await page.waitForTimeout(100);
    assert.equal(await u.name.textContent(), 'article.card');
    // With nothing selected, a double click selects and goes one layer down in one go.
    await page.keyboard.press('Escape');
    await next.dblclick();
    await eventually(() => u.name.textContent(), 'h2');
    assert.equal(await u.changes.count(), 0);
  });

  test('Shift + click selects several elements; edits and moves go to all of them', async () => {
    await selectCard();
    const second = await page.locator('.card').nth(1).boundingBox();
    await page.keyboard.down('Shift');
    await page.mouse.click(second.x + 6, second.y + 6);
    await page.keyboard.up('Shift');
    await eventually(() => u.name.textContent(), '2 selected');
    await eventually(() => u.otherOutlines.count(), 1);
    assert.equal(await u.action('parent').isDisabled(), true);

    await u.field('padding-top').fill('24');
    await u.field('padding-top').press('Enter');
    await u.field('padding-top').press('Escape');
    assert.equal(await computed(page, CARD, 'padding-top'), '24px');
    assert.equal(await computed(page, '.card:nth-of-type(2)', 'padding-top'), '24px');
    await page.keyboard.press('ArrowDown');
    await eventually(() => computed(page, '.card:nth-of-type(2)', 'translate'), '0px 4px');
    assert.equal(await computed(page, CARD, 'translate'), '0px 4px');
    assert.equal(await u.changes.count(), 2);

    // Dragging one of them moves both.
    await page.mouse.move(second.x + 6, second.y + 10);
    await page.mouse.down();
    await page.mouse.move(second.x + 6, second.y + 10 + 60, { steps: 4 });
    await page.mouse.up();
    await eventually(() => computed(page, CARD, 'translate'), '0px 64px');
    assert.equal(await computed(page, '.card:nth-of-type(2)', 'translate'), '0px 64px');

    // One undo per gesture, for both elements at once.
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await eventually(() => computed(page, '.card:nth-of-type(2)', 'translate'), 'none');
    assert.equal(await computed(page, CARD, 'translate'), 'none');

    // Shift + click on a selected element takes it out again.
    await page.keyboard.down('Shift');
    await page.mouse.click(second.x + 6, second.y + 6);
    await page.keyboard.up('Shift');
    await eventually(() => u.name.textContent(), 'article.card');
    await eventually(() => u.otherOutlines.count(), 0);
  });

  test('a moved element stops where it lines up with a neighbour, and guides show the lines', async () => {
    await selectCard();
    const first = await page.locator('.card').first().boundingBox();
    const second = await page.locator('.card').nth(1).boundingBox();
    const dx = second.x - first.x;
    // Let go 3px short on x and 3px off on y: it lands exactly on the second card.
    await page.mouse.move(first.x + 6, first.y + 6);
    await page.mouse.down();
    await page.mouse.move(first.x + 6 + dx - 3, first.y + 6 + 3, { steps: 8 });
    await eventually(() => u.guides.count(), 2);
    const during = await page.locator('.card').first().boundingBox();
    assert.ok(Math.abs(during.x - second.x) < 0.01 && Math.abs(during.y - second.y) < 0.01, JSON.stringify(during));
    await page.mouse.up();
    await eventually(() => u.guides.count(), 0);
    await page.keyboard.press('Control+z');
    await eventually(() => computed(page, CARD, 'translate'), 'none');

    // With Shift held during the drag it goes exactly where the pointer goes, in 1px steps.
    await page.mouse.move(first.x + 6, first.y + 6);
    await page.mouse.down();
    await page.keyboard.down('Shift');
    await page.mouse.move(first.x + 6 + 303, first.y + 6 + 3, { steps: 8 });
    await eventually(() => computed(page, CARD, 'translate'), '303px 3px');
    assert.equal(await u.guides.count(), 0);
    await page.mouse.up();
    await page.keyboard.up('Shift');
  });

  test('the layers panel lists the page, follows the selection, and selects and outlines from its rows', async () => {
    await open('/demo.html', { layers: true });
    await u.layers.waitFor();
    assert.deepEqual(await u.layers.locator('.yk-layer-row').allInnerTexts(), [
      'header.site-header',
      'section#hero',
      'section#beans.cards',
      'section#story.story',
      'section.night',
      'footer',
    ]);

    // Selecting on the page opens the branch and marks the row.
    await selectCard();
    await eventually(() => u.layers.locator('.yk-layer-row[aria-selected="true"]').allInnerTexts(), ['article.card']);
    assert.equal(await u.layerRow('section#beans.cards').getAttribute('aria-expanded'), 'true');

    // Pointing at a row outlines its element; a click anywhere on the row selects it.
    const hero = await u.layerRow('section#hero').boundingBox();
    await page.mouse.move(hero.x + hero.width - 4, hero.y + hero.height / 2);
    await eventually(async () => /^section#hero/.test(await u.hoverTag.textContent()), true);
    await page.mouse.click(hero.x + hero.width - 4, hero.y + hero.height / 2);
    await eventually(() => u.name.textContent(), 'section#hero');

    // Shift + click adds a row to the selection.
    await u.layerRow('header.site-header').locator('.yk-layer-row__select').click({ modifiers: ['Shift'] });
    await eventually(() => u.name.textContent(), '2 selected');
    assert.equal(await u.layers.locator('.yk-layer-row[aria-selected="true"]').count(), 2);

    // The chevron opens and closes a layer without selecting it.
    await u.layerRow('section#hero').locator('.yk-layer-row__toggle').click();
    await eventually(() => u.layerRow('h1').count(), 1);
    await u.layerRow('section#hero').locator('.yk-layer-row__toggle').click();
    await eventually(() => u.layerRow('h1').count(), 0);
    assert.equal(await u.name.textContent(), '2 selected');

    // The header button hides the panel, and it stays hidden after a reload.
    await u.action('layers').click();
    await eventually(() => u.layers.isVisible(), false);
    await page.goto(server.origin + '/demo.html');
    await browser.clickAction();
    await u.panel.waitFor();
    assert.equal(await u.layers.isVisible(), false);
    await u.action('layers').click();
    await eventually(() => u.layers.isVisible(), true);

    // On a small window there is no room for it.
    await page.setViewportSize({ width: 400, height: 760 });
    await eventually(() => u.layers.isVisible(), false);
  });

  test('the position buttons move the selection by the step, and the reset puts it back', async () => {
    for (const name of ['left', 'up', 'down', 'right', 'reset']) assert.equal(await u.action(`move-${name}`).isDisabled(), true);
    await selectCard();
    assert.equal(await u.action('move-reset').isDisabled(), true);
    await u.action('move-right').click();
    await u.action('move-right').click();
    await u.action('move-down').click();
    await eventually(() => computed(page, CARD, 'translate'), '8px 4px');
    await u.action('move-up').click({ modifiers: ['Shift'] });
    await u.action('move-left').click();
    await eventually(() => computed(page, CARD, 'translate'), '4px 3px');
    await eventually(() => u.action('move-reset').isDisabled(), false);

    // Reset touches the position only.
    await u.field('padding-top').fill('24');
    await u.field('padding-top').press('Enter');
    await u.action('move-reset').click();
    await eventually(() => computed(page, CARD, 'translate'), 'none');
    assert.equal(await computed(page, CARD, 'padding-top'), '24px');
    await eventually(() => u.action('move-reset').isDisabled(), true);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+z');
    await eventually(() => computed(page, CARD, 'translate'), '4px 3px');
  });

  test('the editor never opens a dialog', async () => {
    let dialogs = 0;
    page.on('dialog', (dialog) => {
      dialogs += 1;
      dialog.dismiss();
    });
    await selectCard();
    await u.field('padding-top').fill('24');
    await u.field('padding-top').press('Enter');
    await u.action('reset-all').click();
    await eventually(() => u.changes.count(), 0);
    // Reset is undone with Undo, not guarded by a confirmation.
    await u.action('undo').click();
    await eventually(() => u.changes.count(), 1);
    assert.equal(dialogs, 0);
    assert.equal(await u.root.locator('dialog, [role="dialog"], [role="alertdialog"], [aria-modal]').count(), 0);
  });

  test('handles of a full-width element stay inside the viewport', async () => {
    const header = await page.locator('.site-header').boundingBox();
    await clear();
    await page.keyboard.down('Control');
    await page.mouse.click(header.x + 400, header.y + 6);
    await page.keyboard.up('Control');
    await eventually(() => u.name.textContent(), 'header.site-header');
    for (const side of ['left', 'right', 'top']) {
      const box = await u.handle('margin', side).boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= 1280 && box.y >= 0, `margin-${side} handle is off screen: ${JSON.stringify(box)}`);
    }
  });
});
