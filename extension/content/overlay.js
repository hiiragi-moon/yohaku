/*
 * On-page overlays: the hovered box, the selected box with its drag handles,
 * and the Alt + hover measurement lines.
 *
 * This file sets geometry only (transform, width, height). Colours, sizes and
 * spacing come from ui/overlay.css and ui/tokens.css.
 */
(() => {
  'use strict';
  const Y = (globalThis.__yohaku ||= {});
  const G = Y.geometry;
  const KINDS = ['margin', 'padding'];
  const MAX_LINES = 4;

  function node(tag, className, attrs = {}) {
    const el = document.createElement(tag);
    el.className = className;
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  }

  /** Move (and optionally size) an element, on whole pixels so strips never gap. */
  function place(el, x, y, w, h) {
    const left = Math.round(x);
    const top = Math.round(y);
    el.style.transform = `translate(${left}px, ${top}px)`;
    if (w !== undefined) {
      el.style.width = `${Math.max(0, Math.round(x + w) - left)}px`;
      el.style.height = `${Math.max(0, Math.round(y + h) - top)}px`;
    }
  }

  function boxLayer(canvas, modifier) {
    const layer = node('div', `yk-layer yk-layer--${modifier}`);
    layer.hidden = true;
    const regions = { margin: {}, padding: {} };
    for (const kind of KINDS) {
      for (const side of G.SIDES) {
        regions[kind][side] = node('div', `yk-region yk-region--${kind}`);
        layer.append(regions[kind][side]);
      }
    }
    const outline = node('div', 'yk-outline');
    const tag = node('div', 'yk-tag');
    const tagName = node('span', 'yk-tag__name');
    const tagSize = node('span', 'yk-tag__size');
    tag.append(tagName, tagSize);
    layer.append(outline, tag);
    canvas.append(layer);
    return { layer, regions, outline, tag, tagName, tagSize };
  }

  function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  function create(root, { onHandleDown }) {
    const canvas = node('div', 'yk-canvas', { 'aria-hidden': 'true' });
    root.append(canvas);

    const hover = boxLayer(canvas, 'hover');
    const selection = boxLayer(canvas, 'selection');

    const handles = { margin: {}, padding: {} };
    for (const kind of KINDS) {
      for (const side of G.SIDES) {
        const el = node('button', 'yk-handle', {
          type: 'button',
          tabindex: '-1',
          'data-kind': kind,
          'data-side': side,
          'data-axis': G.axisOf(side),
        });
        const value = node('span', 'yk-handle__value');
        el.append(node('span', 'yk-handle__bar'), value);
        el.addEventListener('pointerdown', (e) => onHandleDown(e, kind, side, el));
        handles[kind][side] = { el, value };
        selection.layer.append(el);
      }
    }

    // An invisible value chip, used to learn how wide a number will render.
    const ruler = node('span', 'yk-handle__value yk-handle__value--ruler');
    selection.layer.append(ruler);
    const widths = new Map();
    function chipWidth(text) {
      if (!widths.has(text)) {
        ruler.textContent = text;
        widths.set(text, ruler.offsetWidth);
      }
      return widths.get(text);
    }

    // The other elements of a multiple selection: an outline each, made as needed.
    const othersLayer = node('div', 'yk-layer yk-layer--others');
    canvas.append(othersLayer);
    const otherOutlines = [];

    // Alignment guides while the selection is being moved: one per axis.
    const guideLayer = node('div', 'yk-layer yk-layer--guides');
    const guides = [node('div', 'yk-measure-line yk-guide'), node('div', 'yk-measure-line yk-guide')];
    guideLayer.append(...guides);
    canvas.append(guideLayer);

    function placeLine(line, item) {
      line.dataset.axis = item.axis;
      const length = `${Math.max(1, Math.round(item.length))}px`;
      line.style.width = item.axis === 'x' ? length : '';
      line.style.height = item.axis === 'y' ? length : '';
      place(line, item.x, item.y);
    }

    const measureLayer = node('div', 'yk-layer yk-layer--measure');
    measureLayer.hidden = true;
    const lines = [];
    for (let i = 0; i < MAX_LINES; i += 1) {
      const line = node('div', 'yk-measure-line');
      const value = node('div', 'yk-measure-value');
      measureLayer.append(line, value);
      lines.push({ line, value });
    }
    canvas.append(measureLayer);

    /** Sizes that depend on tokens, read from CSS so they are defined in one place. */
    let sizes = null;
    function readSizes() {
      const cs = getComputedStyle(root);
      const token = (name) => parseFloat(cs.getPropertyValue(name)) || 0;
      sizes = {
        gap: token('--yk-spacing-xs'),
        minOffset: token('--yk-spacing-s-nudge'),
        inset: token('--yk-spacing-xxs'),
        minEdge: token('--yk-size-handle-long'),
        minSpan: token('--yk-size-hit-long'),
        hitShort: token('--yk-size-hit-short'),
        chipHeight: token('--yk-line-height-200'),
      };
    }

    function renderBox(parts, model, viewport) {
      parts.layer.hidden = !model;
      if (!model) return;
      if (!sizes) readSizes();

      const regions = G.boxRegions(model.box);
      for (const kind of KINDS) {
        for (const side of G.SIDES) {
          const r = regions[kind][side];
          const el = parts.regions[kind][side];
          el.hidden = r.w < 0.5 || r.h < 0.5;
          if (!el.hidden) place(el, r.x, r.y, r.w, r.h);
        }
      }

      const { rect } = model.box;
      place(parts.outline, rect.left, rect.top, rect.width, rect.height);

      setText(parts.tagName, model.label);
      setText(parts.tagSize, model.size);
      parts.tag.hidden = false;
      const tagW = parts.tag.offsetWidth;
      const tagH = parts.tag.offsetHeight;
      const { gap } = sizes;
      // The selection keeps a band clear for its margin handles.
      const band = parts === selection ? sizes.hitShort : 0;
      const clear = (side) => Math.max(side === 'top' ? regions.margin.top.h : regions.margin.bottom.h, band) + gap;
      // Above the box and its margin; if there is no room, below; if neither, inside the top edge.
      let y = rect.top - clear('top') - tagH;
      if (y < gap) {
        const below = rect.top + rect.height + clear('bottom');
        y = below + tagH + gap <= viewport.height ? below : Math.max(rect.top, 0) + gap;
      }
      const x = Math.min(Math.max(rect.left, gap), Math.max(gap, viewport.width - tagW - gap));
      place(parts.tag, x, y);
      parts.tagRect = { x, y, w: tagW, h: tagH };
    }

    /** Two labels never sit on top of each other: the selection's wins. */
    function settleTags() {
      const a = selection.layer.hidden ? null : selection.tagRect;
      const b = hover.layer.hidden ? null : hover.tagRect;
      if (!b) return;
      hover.tag.hidden = !!a && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    }

    function renderHandles(model, viewport) {
      if (!model) return;
      const text = (kind, side) => G.formatPx(model.box[kind][side]);
      // A number fits when its strip is at least as thick as the chip that shows it.
      const chip = (kind, side) => (G.axisOf(side) === 'y' ? sizes.chipHeight : chipWidth(text(kind, side)));
      const compact = (kind, side, thickness) => thickness < chip(kind, side);
      const extent = (kind, side, thickness) => (compact(kind, side, thickness) ? sizes.hitShort : chip(kind, side));

      const layout = G.handleLayout(model.box, viewport, { ...sizes, extent });
      for (const kind of KINDS) {
        for (const side of G.SIDES) {
          const { el, value } = handles[kind][side];
          const p = layout[kind][side];
          el.hidden = !p;
          if (!p) continue;
          setText(value, text(kind, side));
          el.toggleAttribute('data-compact', p.squeezed || compact(kind, side, p.thickness));
          place(el, p.x, p.y);
        }
      }
    }

    return {
      renderHover(model, viewport) {
        renderBox(hover, model, viewport);
        settleTags();
      },

      renderSelection(model, viewport) {
        renderBox(selection, model, viewport);
        renderHandles(model, viewport);
        // The hover label is measured again on its next render; until then it keeps its place.
        if (!hover.layer.hidden) settleTags();
      },

      /** rects: the other selected elements, without the primary one. */
      renderOthers(rects) {
        while (otherOutlines.length < rects.length) {
          const outline = node('div', 'yk-outline');
          otherOutlines.push(outline);
          othersLayer.append(outline);
        }
        otherOutlines.forEach((outline, i) => {
          const r = rects[i];
          outline.hidden = !r;
          if (r) place(outline, r.left, r.top, r.width, r.height);
        });
      },

      renderGuides(list) {
        guides.forEach((line, i) => {
          line.hidden = !list[i];
          if (list[i]) placeLine(line, list[i]);
        });
      },

      /** Highlight the handles and strips being edited. `sides` may be empty. */
      setActive(kind, sides) {
        for (const k of KINDS) {
          for (const side of G.SIDES) {
            const on = k === kind && sides.includes(side);
            handles[k][side].el.toggleAttribute('data-active', on);
            selection.regions[k][side].toggleAttribute('data-active', on);
          }
        }
      },

      renderMeasure(found) {
        const list = found ?? [];
        measureLayer.hidden = list.length === 0;
        lines.forEach(({ line, value }, i) => {
          const item = list[i];
          line.hidden = value.hidden = !item;
          if (!item) return;
          placeLine(line, item);
          setText(value, G.formatPx(Math.round(item.length)));
          const midX = item.axis === 'x' ? item.x + item.length / 2 : item.x;
          const midY = item.axis === 'y' ? item.y + item.length / 2 : item.y;
          place(value, midX, midY);
        });
      },
    };
  }

  Y.overlay = { create };
})();
