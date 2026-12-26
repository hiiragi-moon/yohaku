import assert from 'node:assert/strict';
import { test } from 'node:test';
import '../../extension/content/geometry.js';

const G = globalThis.__yohaku.geometry;

const sides = (top, right = top, bottom = top, left = right) => ({ top, right, bottom, left });
const box = (overrides = {}) => ({
  rect: { left: 100, top: 200, width: 300, height: 120 },
  margin: sides(0),
  border: sides(0),
  padding: sides(0),
  scaleX: 1,
  scaleY: 1,
  ...overrides,
});
const SIZES = { minOffset: 6, minEdge: 16, minSpan: 24, inset: 2, extent: () => 12 };
const VIEWPORT = { width: 1280, height: 800 };

test('px reads computed values and treats keywords as 0', () => {
  assert.equal(G.px('21.44px'), 21.44);
  assert.equal(G.px('normal'), 0);
  assert.equal(G.px('auto'), 0);
  assert.equal(G.px(''), 0);
});

test('formatPx keeps at most two decimals and never prints -0', () => {
  assert.equal(G.formatPx(16), '16');
  assert.equal(G.formatPx(21.444), '21.44');
  assert.equal(G.formatPx(12.5), '12.5');
  assert.equal(G.formatPx(-0), '0');
  assert.equal(G.formatPx(-8), '-8');
});

test('parseInput accepts plain numbers and px, and rejects anything else', () => {
  assert.equal(G.parseInput('16'), 16);
  assert.equal(G.parseInput(' 16px '), 16);
  assert.equal(G.parseInput('1.5'), 1.5);
  assert.equal(G.parseInput('.5'), 0.5);
  assert.equal(G.parseInput(''), null);
  assert.equal(G.parseInput('abc'), null);
  assert.equal(G.parseInput('16em'), null);
  assert.equal(G.parseInput('1e3'), null);
});

test('parseInput allows negative values for margin only', () => {
  assert.equal(G.parseInput('-8'), null);
  assert.equal(G.parseInput('-8', { allowNegative: true }), -8);
});

test('Shift flips the step: fine on a grid step, 10px on a 1px step', () => {
  assert.equal(G.effectiveStep(4, false), 4);
  assert.equal(G.effectiveStep(4, true), 1);
  assert.equal(G.effectiveStep(8, true), 1);
  assert.equal(G.effectiveStep(1, false), 1);
  assert.equal(G.effectiveStep(1, true), 10);
});

test('nudge moves to the next grid line, including from an off-grid value', () => {
  assert.equal(G.nudge(16, 1, 4), 20);
  assert.equal(G.nudge(16, -1, 4), 12);
  assert.equal(G.nudge(18, 1, 4), 20);
  assert.equal(G.nudge(18, -1, 4), 16);
  assert.equal(G.nudge(0, -1, 4), -4);
  assert.equal(G.nudge(21.44, 1, 1), 22);
  assert.equal(G.nudge(21.44, -1, 1), 21);
});

test('padding grows when dragged into the element', () => {
  const base = { kind: 'padding', start: 18, dx: 0, dy: 0, step: 1 };
  assert.equal(G.dragValue({ ...base, side: 'top', dy: 10 }), 28);
  assert.equal(G.dragValue({ ...base, side: 'bottom', dy: -10 }), 28);
  assert.equal(G.dragValue({ ...base, side: 'left', dx: 10 }), 28);
  assert.equal(G.dragValue({ ...base, side: 'right', dx: -10 }), 28);
});

test('margin grows when dragged away from the element', () => {
  const base = { kind: 'margin', start: 13, dx: 0, dy: 0, step: 1 };
  assert.equal(G.dragValue({ ...base, side: 'top', dy: -10 }), 23);
  assert.equal(G.dragValue({ ...base, side: 'bottom', dy: 10 }), 23);
  assert.equal(G.dragValue({ ...base, side: 'left', dx: -10 }), 23);
  assert.equal(G.dragValue({ ...base, side: 'right', dx: 10 }), 23);
});

test('dragValue snaps to the step', () => {
  assert.equal(G.dragValue({ kind: 'padding', side: 'top', start: 18, dx: 0, dy: 9, step: 4 }), 28);
  assert.equal(G.dragValue({ kind: 'padding', side: 'top', start: 18, dx: 0, dy: 7, step: 4 }), 24);
  assert.equal(G.dragValue({ kind: 'padding', side: 'top', start: 18, dx: 0, dy: 9, step: 8 }), 24);
});

test('padding stops at 0, margin may go negative', () => {
  assert.equal(G.dragValue({ kind: 'padding', side: 'top', start: 8, dx: 0, dy: -50, step: 1 }), 0);
  assert.equal(G.dragValue({ kind: 'margin', side: 'bottom', start: 8, dx: 0, dy: -50, step: 1 }), -42);
});

test('dragValue converts screen pixels on a scaled element', () => {
  assert.equal(G.dragValue({ kind: 'padding', side: 'top', start: 10, dx: 0, dy: 30, scaleY: 1.5, step: 1 }), 30);
  assert.equal(G.dragValue({ kind: 'padding', side: 'left', start: 10, dx: 30, dy: 0, scaleX: 2, step: 1 }), 25);
});

test('Alt edits the opposite side, Alt + Shift edits all four', () => {
  assert.deepEqual(G.affectedSides('top'), ['top']);
  assert.deepEqual(G.affectedSides('top', { alt: true }), ['top', 'bottom']);
  assert.deepEqual(G.affectedSides('left', { alt: true }), ['left', 'right']);
  assert.deepEqual(G.affectedSides('left', { alt: true, shift: true }), ['top', 'right', 'bottom', 'left']);
  assert.deepEqual(G.affectedSides('left', { shift: true }), ['left']);
});

test('boxRegions places margin strips outside and padding strips inside the border', () => {
  const r = G.boxRegions(box({ margin: sides(10, 20, 30, 40), border: sides(2), padding: sides(8, 16, 24, 32) }));
  assert.deepEqual(r.margin.top, { x: 100, y: 190, w: 300, h: 10 });
  assert.deepEqual(r.margin.bottom, { x: 100, y: 320, w: 300, h: 30 });
  assert.deepEqual(r.margin.left, { x: 60, y: 200, w: 40, h: 120 });
  assert.deepEqual(r.margin.right, { x: 400, y: 200, w: 20, h: 120 });
  assert.deepEqual(r.padding.top, { x: 102, y: 202, w: 296, h: 8 });
  assert.deepEqual(r.padding.bottom, { x: 102, y: 294, w: 296, h: 24 });
  assert.deepEqual(r.padding.left, { x: 102, y: 210, w: 32, h: 84 });
  assert.deepEqual(r.padding.right, { x: 382, y: 210, w: 16, h: 84 });
  assert.deepEqual(r.content, { x: 134, y: 210, w: 248, h: 84 });
});

test('boxRegions draws nothing for a negative margin and scales with the element', () => {
  const negative = G.boxRegions(box({ margin: sides(-12) }));
  assert.equal(negative.margin.top.h, 0);
  assert.equal(negative.margin.left.w, 0);
  const scaled = G.boxRegions(box({ padding: sides(10), scaleX: 2, scaleY: 1.5 }));
  assert.equal(scaled.padding.top.h, 15);
  assert.equal(scaled.padding.left.w, 20);
});

test('handles sit in the middle of a thick strip and 6px off the edge of a thin one', () => {
  const thick = G.handleLayout(box({ margin: sides(40), padding: sides(32) }), VIEWPORT, SIZES);
  assert.deepEqual(thick.margin.top, { x: 250, y: 180, thickness: 40, squeezed: false });
  assert.deepEqual(thick.padding.top, { x: 250, y: 216, thickness: 32, squeezed: false });
  assert.deepEqual(thick.padding.left, { x: 116, y: 260, thickness: 32, squeezed: false });

  const thin = G.handleLayout(box(), VIEWPORT, SIZES);
  assert.equal(thin.margin.top.y, 194);
  assert.equal(thin.padding.top.y, 206);
  assert.equal(thin.margin.right.x, 406);
  assert.equal(thin.padding.right.x, 394);
});

test('on a full-bleed element the margin handle stays on screen and padding moves clear of it', () => {
  const full = box({ rect: { left: 0, top: 0, width: 1280, height: 60 } });
  const layout = G.handleLayout(full, VIEWPORT, SIZES);
  assert.equal(layout.margin.left.x, 8);
  assert.equal(layout.padding.left.x, 20);
  assert.equal(layout.margin.top.y, 8);
  assert.equal(layout.padding.top.y, 20);
  assert.equal(layout.margin.right.x, 1272);
  assert.equal(layout.padding.right.x, 1260);
});

// A 24px number chip on padding that is thick enough to hold it, a 12px bar otherwise.
const CHIP = { ...SIZES, extent: (kind, side, thickness) => (kind === 'padding' && thickness >= 24 ? 24 : 12) };

test('a wide number chip pushes the padding handle further in, so the two never overlap', () => {
  const full = box({ rect: { left: 0, top: 100, width: 1280, height: 60 }, padding: sides(0, 40) });
  const layout = G.handleLayout(full, VIEWPORT, CHIP);
  assert.equal(layout.margin.left.x, 8);
  // The chip spans 14–38, inside the 40px strip.
  assert.deepEqual(layout.padding.left, { x: 26, y: 130, thickness: 40, squeezed: false });
});

test('a chip pushed past the end of its strip becomes a bar, so it does not cover the content', () => {
  const full = box({ rect: { left: 0, top: 100, width: 1280, height: 60 }, padding: sides(0, 30) });
  const layout = G.handleLayout(full, VIEWPORT, CHIP);
  // As a chip it would span 14–38, over the content that starts at 30. The bar spans 14–26.
  assert.deepEqual(layout.padding.left, { x: 20, y: 130, thickness: 30, squeezed: true });
  assert.deepEqual(layout.padding.right, { x: 1260, y: 130, thickness: 30, squeezed: true });
});

test('handles follow the visible part of an edge on an element wider than the viewport', () => {
  const wide = box({ rect: { left: -400, top: 100, width: 2400, height: 200 } });
  assert.equal(G.handleLayout(wide, VIEWPORT, SIZES).margin.top.x, 640);
});

test('an element too small to hold handles gets none', () => {
  const tiny = G.handleLayout(box({ rect: { left: 100, top: 100, width: 12, height: 12 } }), VIEWPORT, SIZES);
  assert.equal(tiny.margin.top, null);
  assert.equal(tiny.padding.left, null);
  const shallow = G.handleLayout(box({ rect: { left: 100, top: 100, width: 200, height: 20 } }), VIEWPORT, SIZES);
  assert.ok(shallow.margin.top);
  assert.equal(shallow.padding.top, null);
  assert.ok(shallow.padding.left);
});

test('measure returns the gap between elements that sit side by side', () => {
  const a = { left: 0, top: 0, width: 100, height: 100 };
  const b = { left: 120, top: 0, width: 100, height: 100 };
  assert.deepEqual(G.measure(a, b), [{ axis: 'x', x: 100, y: 50, length: 20 }]);
});

test('measure ignores edge offsets between neighbours of different height', () => {
  const a = { left: 0, top: 0, width: 100, height: 100 };
  const b = { left: 124, top: 0, width: 100, height: 111 };
  assert.deepEqual(G.measure(a, b), [{ axis: 'x', x: 100, y: 50, length: 24 }]);
});

test('measure returns the gap between stacked elements', () => {
  const a = { left: 0, top: 0, width: 100, height: 40 };
  const b = { left: 0, top: 64, width: 100, height: 40 };
  assert.deepEqual(G.measure(a, b), [{ axis: 'y', x: 50, y: 40, length: 24 }]);
});

test('measure returns the four insets when one element contains the other', () => {
  const child = { left: 30, top: 20, width: 100, height: 50 };
  const parent = { left: 0, top: 0, width: 200, height: 100 };
  const lines = G.measure(child, parent);
  assert.deepEqual(
    lines.map((l) => [l.axis, l.length]),
    [['x', 30], ['x', 70], ['y', 20], ['y', 30]],
  );
});

test('translate values are read, moved in steps and written back', () => {
  assert.deepEqual(G.parseTranslate('none'), { x: 0, y: 0 });
  assert.deepEqual(G.parseTranslate('8px'), { x: 8, y: 0 });
  assert.deepEqual(G.parseTranslate('-4.5px 12px'), { x: -4.5, y: 12 });
  assert.deepEqual(G.parseTranslate('10% 2em'), { x: 0, y: 0 });
  assert.deepEqual(G.moveValue({ start: { x: 8, y: 0 }, dx: 21, dy: -9, step: 4 }), { x: 28, y: -8 });
  assert.deepEqual(G.moveValue({ start: { x: 0, y: 0 }, dx: 21, dy: 9, scaleX: 2, scaleY: 2, step: 1 }), { x: 11, y: 5 });
  assert.equal(G.formatTranslate({ x: 20, y: -8 }), '20px -8px');
});

test('a drag stops on the edges and centres of its neighbours, and moves in steps otherwise', () => {
  const rect = { left: 100, top: 100, width: 80, height: 40 };
  const targets = [{ left: 300, top: 97, width: 80, height: 40 }, { left: 300, top: 300, width: 200, height: 40 }];
  const far = G.snapMove({ rect, dx: 21, dy: 50, targets, threshold: 6, step: 4 });
  assert.deepEqual(far, { dx: 20, dy: 52, guides: [] });

  // 3px short of the first target's top edge: it stops there, and x still moves in steps.
  const top = G.snapMove({ rect, dx: 21, dy: -1, targets, threshold: 6, step: 4 });
  assert.equal(top.dy, -3);
  assert.equal(top.dx, 20);
  assert.deepEqual(top.guides, [{ axis: 'x', x: 120, y: 97, length: 260 }]);

  // Centre to centre on x with the second target (centre at 400): 140 + dx = 400.
  const centre = G.snapMove({ rect, dx: 258, dy: 50, targets, threshold: 6, step: 4 });
  assert.equal(centre.dx, 260);
  assert.deepEqual(centre.guides, [{ axis: 'y', x: 400, y: 152, length: 188 }]);
});

test('union is the box around several rectangles', () => {
  assert.deepEqual(G.union([{ left: 10, top: 20, width: 30, height: 10 }, { left: 0, top: 25, width: 20, height: 30 }]), { left: 0, top: 20, width: 40, height: 35 });
});
