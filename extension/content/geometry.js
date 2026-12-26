/*
 * Pure geometry and number helpers. No DOM access, so this file is unit-tested in Node.
 */
(() => {
  'use strict';
  const Y = (globalThis.__yohaku ||= {});

  const SIDES = ['top', 'right', 'bottom', 'left'];
  const OPPOSITE = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
  const BIG_STEP = 10;

  /** 'y' for top/bottom (the handle moves vertically), 'x' for left/right. */
  const axisOf = (side) => (side === 'top' || side === 'bottom' ? 'y' : 'x');

  /** Computed-style string to number. 'normal', 'auto' and '' become 0. */
  function px(value) {
    const n = parseFloat(value);
    return Number.isFinite(n) ? n : 0;
  }

  /** Number to a short string: at most two decimals, no trailing zeros, no '-0'. */
  function formatPx(n) {
    const rounded = Math.round(n * 100) / 100;
    return String(Object.is(rounded, -0) ? 0 : rounded);
  }

  /** Text typed into a field to a number, or null when it is not a valid length. */
  function parseInput(text, { allowNegative = false } = {}) {
    const m = /^\s*(-?(?:\d+\.?\d*|\.\d+))\s*(?:px)?\s*$/i.exec(String(text));
    if (!m) return null;
    const n = Number(m[1]);
    if (!Number.isFinite(n)) return null;
    if (n < 0 && !allowNegative) return null;
    return n;
  }

  /**
   * Shift flips between coarse and fine: on a 4 or 8px step it gives 1px,
   * on a 1px step it gives the 10px "big nudge".
   */
  function effectiveStep(step, shiftKey) {
    if (!shiftKey) return step;
    return step === 1 ? BIG_STEP : 1;
  }

  function snap(value, step) {
    return Math.round(value / step) * step;
  }

  /** The x and y of a computed `translate` value ("none", "8px", "8px 16px"). Other units read as 0. */
  function parseTranslate(text) {
    const [x = 0, y = 0] = String(text ?? '')
      .split(/\s+/)
      .map((part) => (/^-?[\d.]+px$/.test(part) ? parseFloat(part) : 0));
    return { x, y };
  }

  /** Where a dragged element lands: the pointer's travel, snapped to the step, added to where it was. */
  function moveValue({ start, dx, dy, scaleX = 1, scaleY = 1, step }) {
    return { x: start.x + snap(dx / scaleX, step), y: start.y + snap(dy / scaleY, step) };
  }

  const formatTranslate = ({ x, y }) => `${formatPx(x)}px ${formatPx(y)}px`;

  /** Next multiple of `step` above (dir > 0) or below (dir < 0) `value`. */
  function nudge(value, dir, step) {
    const eps = 1e-6;
    if (dir > 0) return Math.floor((value + eps) / step) * step + step;
    return Math.ceil((value - eps) / step) * step - step;
  }

  const minOf = (kind) => (kind === 'margin' ? -Infinity : 0);

  /**
   * Which pointer direction grows a value. Padding grows when you drag into
   * the element, margin grows when you drag away from it.
   */
  function dragSign(kind, side) {
    const inward = side === 'top' || side === 'left' ? 1 : -1;
    return kind === 'padding' ? inward : -inward;
  }

  function dragValue({ kind, side, start, dx, dy, scaleX = 1, scaleY = 1, step = 1 }) {
    const delta = axisOf(side) === 'y' ? dy / scaleY : dx / scaleX;
    const raw = start + dragSign(kind, side) * delta;
    return Math.max(minOf(kind), snap(raw, step));
  }

  /** Alt edits the opposite side too. Alt + Shift edits all four. */
  function affectedSides(side, { alt = false, shift = false } = {}) {
    if (alt && shift) return SIDES.slice();
    if (alt) return [side, OPPOSITE[side]];
    return [side];
  }

  /**
   * Screen rectangles for each margin and padding strip.
   * `box` holds CSS px values; `scaleX/scaleY` convert them to screen px.
   */
  function boxRegions(box) {
    const { rect, scaleX: sx = 1, scaleY: sy = 1 } = box;
    const m = scaleSides(box.margin, sx, sy);
    const b = scaleSides(box.border, sx, sy);
    const p = scaleSides(box.padding, sx, sy);
    const pos = (n) => Math.max(0, n);

    const innerX = rect.left + b.left;
    const innerY = rect.top + b.top;
    const innerW = pos(rect.width - b.left - b.right);
    const innerH = pos(rect.height - b.top - b.bottom);
    const midH = pos(innerH - pos(p.top) - pos(p.bottom));

    return {
      margin: {
        top: { x: rect.left, y: rect.top - pos(m.top), w: rect.width, h: pos(m.top) },
        bottom: { x: rect.left, y: rect.top + rect.height, w: rect.width, h: pos(m.bottom) },
        left: { x: rect.left - pos(m.left), y: rect.top, w: pos(m.left), h: rect.height },
        right: { x: rect.left + rect.width, y: rect.top, w: pos(m.right), h: rect.height },
      },
      padding: {
        top: { x: innerX, y: innerY, w: innerW, h: Math.min(pos(p.top), innerH) },
        bottom: { x: innerX, y: innerY + innerH - Math.min(pos(p.bottom), innerH), w: innerW, h: Math.min(pos(p.bottom), innerH) },
        left: { x: innerX, y: innerY + pos(p.top), w: Math.min(pos(p.left), innerW), h: midH },
        right: { x: innerX + innerW - Math.min(pos(p.right), innerW), y: innerY + pos(p.top), w: Math.min(pos(p.right), innerW), h: midH },
      },
      content: {
        x: innerX + pos(p.left),
        y: innerY + pos(p.top),
        w: pos(innerW - pos(p.left) - pos(p.right)),
        h: midH,
      },
    };
  }

  function scaleSides(s, sx, sy) {
    return { top: s.top * sy, right: s.right * sx, bottom: s.bottom * sy, left: s.left * sx };
  }

  /**
   * Where each handle sits. A handle is centred in its strip; when the strip
   * is thin it stays `minOffset` away from the edge (inside for padding,
   * outside for margin) so the two kinds never sit on top of each other.
   * `sizes.extent(kind, side, thickness)` says how much room a handle takes
   * across its edge. Returns null for a handle that has no room. A padding
   * handle that was pushed off its own strip is `squeezed`: it is drawn in its
   * compact form so that it does not cover the element's content.
   */
  function handleLayout(box, viewport, sizes) {
    const { rect } = box;
    const regions = boxRegions(box);
    const { minOffset, minEdge, minSpan, inset, extent } = sizes;
    const out = { margin: {}, padding: {} };

    for (const side of SIDES) {
      const vertical = axisOf(side) === 'y';
      const edgeLength = vertical ? rect.width : rect.height;
      const along = vertical
        ? visibleCentre(rect.left, rect.left + rect.width, viewport.width)
        : visibleCentre(rect.top, rect.top + rect.height, viewport.height);
      // Outward direction on the cross axis.
      const outward = side === 'top' || side === 'left' ? -1 : 1;
      const edge = { top: rect.top, bottom: rect.top + rect.height, left: rect.left, right: rect.left + rect.width }[side];
      const limit = vertical ? viewport.height : viewport.width;

      const mRegion = regions.margin[side];
      const pRegion = regions.padding[side];
      const mThickness = vertical ? mRegion.h : mRegion.w;
      const pThickness = vertical ? pRegion.h : pRegion.w;
      const borderWidth = (vertical ? box.border[side] * (box.scaleY ?? 1) : box.border[side] * (box.scaleX ?? 1)) || 0;

      let mCross = edge + outward * Math.max(mThickness / 2, minOffset);
      let pCross = edge - outward * (borderWidth + Math.max(pThickness / 2, minOffset));

      const mExtent = extent('margin', side, mThickness);
      let pExtent = extent('padding', side, pThickness);
      // Keep a handle on screen when its edge is on screen (full-bleed sections).
      if (edge >= 0 && edge <= limit) {
        mCross = Math.min(Math.max(mCross, mExtent / 2 + inset), limit - mExtent / 2 - inset);
      }
      let squeezed = false;
      if (Math.abs(pCross - mCross) < (mExtent + pExtent) / 2) {
        pCross = mCross - outward * ((mExtent + pExtent) / 2);
        // How far the handle now reaches into the element, against how deep its strip is.
        const reach = (edge - pCross) * outward + pExtent / 2;
        if (reach > borderWidth + pThickness + 0.5) {
          squeezed = true;
          pExtent = extent('padding', side, 0);
          pCross = mCross - outward * ((mExtent + pExtent) / 2);
        }
      }

      const span = vertical ? rect.height : rect.width;
      const hasRoom = edgeLength >= minEdge;
      out.margin[side] = hasRoom ? point(vertical, along, mCross, mThickness, false) : null;
      out.padding[side] = hasRoom && span >= minSpan ? point(vertical, along, pCross, pThickness, squeezed) : null;
    }
    return out;
  }

  function point(vertical, along, cross, thickness, squeezed) {
    return vertical ? { x: along, y: cross, thickness, squeezed } : { x: cross, y: along, thickness, squeezed };
  }

  /** Centre of the part of [start, end] that is inside [0, limit]. */
  function visibleCentre(start, end, limit) {
    const a = Math.max(start, 0);
    const b = Math.min(end, limit);
    return b > a ? (a + b) / 2 : (start + end) / 2;
  }

  /**
   * Distances between two rectangles, the way Figma shows them on Alt + hover:
   * the gap when they sit apart, or the insets when one contains the other.
   */
  function measure(a, b) {
    const lines = [];
    const ar = edges(a);
    const br = edges(b);

    const apartX = br.right <= ar.left || br.left >= ar.right;
    const apartY = br.bottom <= ar.top || br.top >= ar.bottom;
    const y = overlapCentre(ar.top, ar.bottom, br.top, br.bottom) ?? (ar.top + ar.bottom) / 2;
    const x = overlapCentre(ar.left, ar.right, br.left, br.right) ?? (ar.left + ar.right) / 2;

    if (br.right <= ar.left) pushX(lines, br.right, ar.left, y);
    else if (br.left >= ar.right) pushX(lines, ar.right, br.left, y);
    if (br.bottom <= ar.top) pushY(lines, br.bottom, ar.top, x);
    else if (br.top >= ar.bottom) pushY(lines, ar.bottom, br.top, x);

    if (!apartX && !apartY) {
      pushX(lines, Math.min(ar.left, br.left), Math.max(ar.left, br.left), y);
      pushX(lines, Math.min(ar.right, br.right), Math.max(ar.right, br.right), y);
      pushY(lines, Math.min(ar.top, br.top), Math.max(ar.top, br.top), x);
      pushY(lines, Math.min(ar.bottom, br.bottom), Math.max(ar.bottom, br.bottom), x);
    }
    return lines;
  }

  function edges(r) {
    return { left: r.left, top: r.top, right: r.left + r.width, bottom: r.top + r.height };
  }

  function overlapCentre(a1, a2, b1, b2) {
    const lo = Math.max(a1, b1);
    const hi = Math.min(a2, b2);
    return hi > lo ? (lo + hi) / 2 : null;
  }

  function pushX(lines, x1, x2, y) {
    if (x2 - x1 >= 0.5) lines.push({ axis: 'x', x: x1, y, length: x2 - x1 });
  }

  function pushY(lines, y1, y2, x) {
    if (y2 - y1 >= 0.5) lines.push({ axis: 'y', x, y: y1, length: y2 - y1 });
  }

  Y.geometry = {
    SIDES,
    OPPOSITE,
    axisOf,
    px,
    formatPx,
    parseInput,
    effectiveStep,
    snap,
    nudge,
    minOf,
    dragSign,
    dragValue,
    parseTranslate,
    moveValue,
    formatTranslate,
    affectedSides,
    boxRegions,
    handleLayout,
    measure,
  };
})();
