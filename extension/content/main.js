/*
 * The controller: mounts the UI, listens to the page, and connects the
 * overlay, the panel and the store. Loaded last; exposes __yohaku.toggle().
 */
(() => {
  'use strict';
  const Y = (globalThis.__yohaku ||= {});
  if (Y.toggle) return;

  const G = Y.geometry;
  const HOST_TAG = 'yohaku-root';
  const SETTINGS_KEY = 'yohaku:settings';
  const DEFAULT_STEP = 4;
  const DRAG_THRESHOLD = 3;
  const GAP_PROPS = ['row-gap', 'column-gap'];
  /** While picking, these never reach the page, so links and buttons stay put. */
  const BLOCKED = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick'];
  /** Structural resets for the host element. Design values live in ui/*.css. */
  const HOST_STYLE = [
    ['all', 'initial'],
    ['position', 'fixed'],
    ['inset', '0'],
    ['display', 'block'],
    ['width', 'auto'],
    ['height', 'auto'],
    ['margin', '0'],
    ['padding', '0'],
    ['border', '0'],
    ['background', 'transparent'],
    ['overflow', 'visible'],
    ['pointer-events', 'none'],
    ['z-index', '2147483647'],
  ];

  const propOf = (kind, side) => `${kind}-${side}`;
  const state = {
    active: false,
    pick: true,
    step: DEFAULT_STEP,
    panelPos: null,
    selected: null,
    hovered: null,
    alt: false,
    drag: null,
    move: null,
    quiet: null,
    frame: 0,
    changesDirty: true,
    keys: { selection: null, hover: null, measure: null },
  };
  let host;
  let shadow;
  let root;
  let overlay;
  let panel;
  let store;

  // Mounting ---------------------------------------------------------------

  function build() {
    document.querySelectorAll(HOST_TAG).forEach((stale) => stale.remove());
    host = document.createElement(HOST_TAG);
    host.setAttribute('popover', 'manual');
    for (const [prop, value] of HOST_STYLE) host.style.setProperty(prop, value, 'important');

    shadow = host.attachShadow({ mode: 'open' });
    const css = globalThis.__yohakuBoot?.css ?? '';
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      shadow.adoptedStyleSheets = [sheet];
    } catch {
      const style = document.createElement('style');
      style.textContent = css;
      shadow.append(style);
    }

    root = document.createElement('div');
    root.className = 'yk-root';
    shadow.append(root);

    store = Y.store.create();
    store.subscribe(() => {
      state.changesDirty = true;
    });
    overlay = Y.overlay.create(root, { onHandleDown });
    panel = Y.panel.create(root, {
      onClose: deactivate,
      onPick: () => setPick(!state.pick),
      onParent: () => move('parent'),
      onCommit: (prop, value, mods) => applyField(prop, value, mods, null),
      onNudge: nudgeField,
      onStep: setStep,
      onMove: (dx, dy, shift) => state.selected && nudgeMove(dx, dy, shift),
      onMoveReset: () => state.selected && store.resetProp(state.selected, 'translate'),
      onUndo: () => store.undo(),
      onRedo: () => store.redo(),
      onResetAll: () => store.resetAll(),
      onResetItem: (el) => store.resetElement(el),
      onSelectItem: (el) => select(el, { reveal: true }),
      onCopy: copyCss,
      onMoved: (pos) => {
        state.panelPos = pos;
        saveSettings();
      },
    });
    panel.setStep(state.step);

    // Keep what happens inside our UI away from the page's own shortcuts and click handlers.
    for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click', 'dblclick', 'keydown', 'keyup', 'keypress', 'wheel', 'contextmenu']) {
      root.addEventListener(type, (e) => e.stopPropagation());
    }
  }

  const listeners = [
    [window, 'pointermove', onPointerMove, { capture: true, passive: true }],
    ...BLOCKED.map((type) => [window, type, onBlocked, { capture: true }]),
    [window, 'keydown', onKeyDown, { capture: true }],
    [window, 'keyup', onKeyUp, { capture: true }],
    [window, 'pointercancel', () => endMove(true), { capture: true }],
    [window, 'blur', onWindowBlur, {}],
    [document, 'pointerleave', onPointerLeave, {}],
  ];

  function activate() {
    if (state.active) return;
    state.active = true;
    document.documentElement.append(host);
    try {
      host.showPopover();
    } catch {
      // No top layer in this browser: the max z-index on the host still applies.
    }
    for (const [target, type, fn, options] of listeners) target.addEventListener(type, fn, options);
    state.keys = { selection: null, hover: null, measure: null };
    state.changesDirty = true;
    state.frame = requestAnimationFrame(tick);
  }

  function deactivate() {
    if (!state.active) return;
    state.active = false;
    endDrag(true);
    endMove(true);
    cancelAnimationFrame(state.frame);
    for (const [target, type, fn, options] of listeners) target.removeEventListener(type, fn, options);
    state.hovered = null;
    state.alt = false;
    host.remove();
  }

  // Settings ---------------------------------------------------------------

  const storage = globalThis.chrome?.storage?.local;

  async function loadSettings() {
    try {
      const saved = (await storage?.get(SETTINGS_KEY))?.[SETTINGS_KEY];
      if (!saved) return;
      if ([1, 4, 8].includes(saved.step)) setStep(saved.step, false);
      if (saved.panel && Number.isFinite(saved.panel.x) && Number.isFinite(saved.panel.y)) {
        state.panelPos = saved.panel;
        panel.setPosition(saved.panel);
      }
    } catch {
      // Defaults are fine.
    }
  }

  function saveSettings() {
    try {
      storage?.set({ [SETTINGS_KEY]: { step: state.step, panel: state.panelPos } })?.catch(() => {});
    } catch {
      // Settings are a convenience; editing still works.
    }
  }

  function setStep(step, save = true) {
    state.step = step;
    panel.setStep(step);
    if (save) saveSettings();
  }

  function setPick(on) {
    state.pick = on;
    if (!on) state.hovered = null;
    panel.setPick(on);
  }

  // Reading the page -------------------------------------------------------

  function readBox(el) {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const sides = (prefix, suffix = '') => Object.fromEntries(G.SIDES.map((s) => [s, G.px(cs.getPropertyValue(`${prefix}-${s}${suffix}`))]));
    // Scaled elements: CSS px and screen px differ, so drags and strips must convert.
    const ratio = (screen, layout) => {
      if (!(layout > 0) || Math.abs(screen - layout) <= 1) return 1;
      const k = screen / layout;
      return Number.isFinite(k) && k > 0.05 && Math.abs(k - 1) > 0.02 ? k : 1;
    };
    return {
      rect: { left: r.left, top: r.top, width: r.width, height: r.height },
      margin: sides('margin'),
      border: sides('border', '-width'),
      padding: sides('padding'),
      gap: { 'row-gap': G.px(cs.rowGap), 'column-gap': G.px(cs.columnGap) },
      gapEnabled: /flex|grid/.test(cs.display),
      scaleX: ratio(r.width, el.offsetWidth),
      scaleY: ratio(r.height, el.offsetHeight),
    };
  }

  const dims = (w, h) => `${G.formatPx(Math.round(w * 10) / 10)} × ${G.formatPx(Math.round(h * 10) / 10)}`;

  function describeBox(el, box) {
    const w = box.rect.width / box.scaleX;
    const h = box.rect.height / box.scaleY;
    const innerW = Math.max(0, w - box.border.left - box.border.right - box.padding.left - box.padding.right);
    const innerH = Math.max(0, h - box.border.top - box.border.bottom - box.padding.top - box.padding.bottom);
    return { label: Y.selector.describe(el), size: dims(w, h), contentSize: dims(innerW, innerH) };
  }

  function elementAt(x, y) {
    let el = document.elementFromPoint(x, y);
    if (!el || el === host) return null;
    while (el.shadowRoot) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    if (el.ownerSVGElement) el = el.ownerSVGElement;
    if (el === document.documentElement) el = document.body;
    return el;
  }

  const hasBox = (el) => !!el && el !== host && el.getClientRects().length > 0;

  // Selection --------------------------------------------------------------

  function select(el, { reveal = false } = {}) {
    state.selected = el;
    if (el && reveal) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function move(direction) {
    const current = state.selected;
    if (!current) return;
    let next = null;
    if (direction === 'parent') {
      const rootNode = current.getRootNode();
      next = current.parentElement ?? (rootNode instanceof ShadowRoot ? rootNode.host : null);
      if (next === document.documentElement) next = null;
    } else if (direction === 'child') {
      next = Array.from(current.children).find(hasBox) ?? Array.from(current.shadowRoot?.children ?? []).find(hasBox);
    } else {
      const siblings = Array.from(current.parentNode?.children ?? []).filter(hasBox);
      const index = siblings.indexOf(current);
      if (siblings.length > 1 && index >= 0) {
        next = siblings[(index + (direction === 'next' ? 1 : -1) + siblings.length) % siblings.length];
      }
    }
    if (next) select(next, { reveal: true });
  }

  // Editing ----------------------------------------------------------------

  const uids = new WeakMap();
  let uidCount = 0;
  const uid = (el) => uids.get(el) ?? (uids.set(el, (uidCount += 1)), uidCount);

  function propsFor(prop, mods) {
    if (GAP_PROPS.includes(prop)) return mods.alt ? GAP_PROPS : [prop];
    const [kind, side] = prop.split('-');
    return G.affectedSides(side, mods).map((s) => propOf(kind, s));
  }

  function applyField(prop, value, mods, key) {
    const el = state.selected;
    if (!el) return;
    store.begin(key);
    for (const p of propsFor(prop, mods)) store.set(el, p, value);
    store.commit();
  }

  function nudgeField(prop, direction, mods) {
    const el = state.selected;
    if (!el) return;
    const kind = prop.split('-')[0];
    const current = G.px(getComputedStyle(el).getPropertyValue(prop));
    // With Alt held, Shift means "all four sides", so it does not change the step.
    const step = G.effectiveStep(state.step, mods.shift && !mods.alt);
    const value = Math.max(G.minOf(kind), G.nudge(current, direction, step));
    applyField(prop, value, mods, `nudge:${uid(el)}:${prop}`);
  }

  async function copyCss() {
    const css = store.toCss();
    if (!css) return;
    let ok = false;
    try {
      await navigator.clipboard.writeText(css);
      ok = true;
    } catch {
      ok = copyWithSelection(css);
    }
    panel.flashCopied(ok);
  }

  /** For pages where the async clipboard is unavailable (plain http, no focus). */
  function copyWithSelection(text) {
    const area = document.createElement('textarea');
    area.className = 'yk-sr-only';
    area.value = text;
    root.append(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }

  // Dragging a handle ------------------------------------------------------

  function onHandleDown(e, kind, side, handle) {
    const el = state.selected;
    if (e.button !== 0 || !el || state.drag) return;
    e.preventDefault();
    panel.blur();
    const box = readBox(el);
    state.drag = {
      el,
      kind,
      side,
      handle,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      start: box[kind][side],
      scaleX: box.scaleX,
      scaleY: box.scaleY,
      moved: false,
      touched: new Set(),
      transition: null,
    };
    handle.setPointerCapture(e.pointerId);
    handle.addEventListener('pointermove', onDragMove);
    handle.addEventListener('pointerup', onDragEnd);
    handle.addEventListener('pointercancel', onDragEnd);
    overlay.setActive(kind, [side]);
    root.dataset.dragging = G.axisOf(side);
  }

  function onDragMove(e) {
    const d = state.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      d.moved = true;
      store.begin();
      // A page transition on margin or padding would make the drag lag behind the pointer.
      d.transition = { value: d.el.style.getPropertyValue('transition'), priority: d.el.style.getPropertyPriority('transition') };
      d.el.style.setProperty('transition', 'none', 'important');
    }
    const mods = { alt: e.altKey, shift: e.shiftKey };
    const step = G.effectiveStep(state.step, mods.shift && !mods.alt);
    const value = G.dragValue({ kind: d.kind, side: d.side, start: d.start, dx, dy, scaleX: d.scaleX, scaleY: d.scaleY, step });
    const sides = G.affectedSides(d.side, mods);

    for (const side of G.SIDES) {
      const prop = propOf(d.kind, side);
      if (sides.includes(side)) {
        store.set(d.el, prop, value);
        d.touched.add(side);
      } else if (d.touched.delete(side)) {
        // The modifier was released mid-drag: this side goes back to where it started.
        store.rollback(d.el, prop);
      }
    }
    overlay.setActive(d.kind, sides);
  }

  function onDragEnd(e) {
    if (state.drag && e.pointerId === state.drag.pointerId) endDrag(e.type === 'pointercancel');
  }

  function endDrag(cancelled) {
    const d = state.drag;
    if (!d) return;
    state.drag = null;
    d.handle.removeEventListener('pointermove', onDragMove);
    d.handle.removeEventListener('pointerup', onDragEnd);
    d.handle.removeEventListener('pointercancel', onDragEnd);
    if (d.handle.hasPointerCapture(d.pointerId)) d.handle.releasePointerCapture(d.pointerId);
    overlay.setActive(null, []);
    delete root.dataset.dragging;

    if (d.moved) {
      if (d.transition.value) d.el.style.setProperty('transition', d.transition.value, d.transition.priority);
      else d.el.style.removeProperty('transition');
      store.commit();
    } else if (!cancelled) {
      // A click without a drag: jump to that number in the panel.
      panel.focusField(propOf(d.kind, d.side));
    }
  }

  // Moving the selected element --------------------------------------------
  // Pressing on the selection and dragging shifts it with `translate`, which
  // leaves the layout around it alone.

  /** True when `el` is `ancestor` or sits inside it, shadow trees included. */
  function within(el, ancestor) {
    for (let n = el; n; n = n.parentNode ?? n.host) {
      if (n === ancestor) return true;
    }
    return false;
  }

  const readTranslate = (el) => G.parseTranslate(getComputedStyle(el).translate);

  function writeTranslate(el, start, next) {
    if (next.x === start.x && next.y === start.y) store.rollback(el, 'translate');
    else store.set(el, 'translate', G.formatTranslate(next));
  }

  function beginMove(e, target) {
    const el = state.selected;
    const box = readBox(el);
    state.move = {
      el,
      target,
      startX: e.clientX,
      startY: e.clientY,
      start: readTranslate(el),
      scaleX: box.scaleX,
      scaleY: box.scaleY,
      moved: false,
      transition: null,
    };
  }

  function onMove(e) {
    const m = state.move;
    const dx = e.clientX - m.startX;
    const dy = e.clientY - m.startY;
    if (!m.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      m.moved = true;
      store.begin();
      m.transition = { value: m.el.style.getPropertyValue('transition'), priority: m.el.style.getPropertyPriority('transition') };
      m.el.style.setProperty('transition', 'none', 'important');
    }
    const step = G.effectiveStep(state.step, e.shiftKey);
    writeTranslate(m.el, m.start, G.moveValue({ start: m.start, dx, dy, scaleX: m.scaleX, scaleY: m.scaleY, step }));
  }

  function endMove(cancelled) {
    const m = state.move;
    if (!m) return;
    state.move = null;
    if (m.moved) {
      if (m.transition.value) m.el.style.setProperty('transition', m.transition.value, m.transition.priority);
      else m.el.style.removeProperty('transition');
      store.commit();
    } else if (!cancelled && m.target !== m.el) {
      // A click without a drag on something inside the selection: select that.
      select(m.target);
    }
  }

  function nudgeMove(dx, dy, shift) {
    const el = state.selected;
    const step = G.effectiveStep(state.step, shift);
    const start = readTranslate(el);
    store.begin(`move:${uid(el)}`);
    writeTranslate(el, { x: NaN, y: NaN }, { x: start.x + dx * step, y: start.y + dy * step });
    store.commit();
  }

  // Page events ------------------------------------------------------------

  const isOurs = (e) => e.composedPath().includes(host);

  function isEditable(target) {
    return target instanceof Element && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
  }

  function onPointerMove(e) {
    state.alt = e.altKey;
    if (state.move) {
      onMove(e);
      return;
    }
    if (state.drag || !state.pick) return;
    if (state.quiet) {
      // After a click that cleared the selection, nothing shows until the pointer moves on.
      if (Math.hypot(e.clientX - state.quiet.x, e.clientY - state.quiet.y) < DRAG_THRESHOLD) return;
      state.quiet = null;
    }
    state.hovered = isOurs(e) ? null : elementAt(e.clientX, e.clientY);
  }

  function onPointerLeave() {
    state.hovered = null;
  }

  function onBlocked(e) {
    if (!state.pick || isOurs(e) || e.button !== 0) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type === 'pointerup') endMove(false);
    if (e.type !== 'pointerdown') return;
    // preventDefault keeps focus where it was, so commit a half-typed field first.
    panel.blur();
    const el = elementAt(e.clientX, e.clientY);
    if (!state.selected) {
      if (el) select(el);
    } else if (el && within(el, state.selected)) {
      beginMove(e, el);
    } else {
      // A click away from the selection clears it first; the next click selects.
      select(null);
      state.hovered = null;
      state.quiet = { x: e.clientX, y: e.clientY };
    }
  }

  function handled(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  function onKeyDown(e) {
    const ours = isOurs(e);
    if (e.key === 'Alt') {
      state.alt = true;
      if (!ours) e.preventDefault();
      return;
    }
    const target = ours ? shadow.activeElement : e.composedPath()[0];
    if (isEditable(target)) return;

    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (mod && !e.altKey && key === 'z') {
      handled(e);
      if (e.shiftKey) store.redo();
      else store.undo();
      return;
    }
    if (mod && !e.altKey && key === 'y') {
      handled(e);
      store.redo();
      return;
    }
    if (e.key === 'Escape') {
      handled(e);
      if (state.selected) select(null);
      else deactivate();
      return;
    }
    if (ours || mod || e.altKey || !state.selected) return;

    if (e.key === 'Enter') move(e.shiftKey ? 'parent' : 'child');
    else if (e.key === 'Tab') move(e.shiftKey ? 'previous' : 'next');
    else if (key === 'm') panel.focusField('margin-top');
    else if (key === 'p') panel.focusField('padding-top');
    else if (e.key === 'ArrowLeft') nudgeMove(-1, 0, e.shiftKey);
    else if (e.key === 'ArrowRight') nudgeMove(1, 0, e.shiftKey);
    else if (e.key === 'ArrowUp') nudgeMove(0, -1, e.shiftKey);
    else if (e.key === 'ArrowDown') nudgeMove(0, 1, e.shiftKey);
    else return;
    handled(e);
  }

  function onKeyUp(e) {
    if (e.key !== 'Alt') return;
    state.alt = false;
    // Stops Windows from moving focus to the browser menu after an Alt drag.
    if (!isOurs(e)) e.preventDefault();
  }

  function onWindowBlur() {
    state.alt = false;
    endMove(true);
  }

  // Frame loop -------------------------------------------------------------
  // Layout can change under us (our own edits, page scripts, scrolling), so the
  // overlays follow the elements every frame and only repaint when something moved.

  function tick() {
    state.frame = requestAnimationFrame(tick);
    if (state.selected && !state.selected.isConnected) state.selected = null;
    if (state.hovered && !state.hovered.isConnected) state.hovered = null;
    const viewport = { width: root.clientWidth, height: root.clientHeight };

    const selected = state.selected;
    const selBox = selected ? readBox(selected) : null;
    const selInfo = selBox ? describeBox(selected, selBox) : null;
    const moved = !!selected && store.has(selected, 'translate');
    const selKey = JSON.stringify([selBox, selInfo, viewport, moved]);
    if (selKey !== state.keys.selection) {
      state.keys.selection = selKey;
      overlay.renderSelection(selBox && { box: selBox, ...selInfo }, viewport);
      panel.setSelection(
        selBox && {
          ...selInfo,
          hasParent: !!selected.parentElement && selected.parentElement !== document.documentElement,
          gapEnabled: selBox.gapEnabled,
          moved,
          values: {
            ...Object.fromEntries(['margin', 'padding'].flatMap((kind) => G.SIDES.map((side) => [propOf(kind, side), selBox[kind][side]]))),
            ...selBox.gap,
          },
        },
      );
    }

    const hovered = !state.drag && !state.move && state.hovered !== selected ? state.hovered : null;
    const hoverBox = hovered ? readBox(hovered) : null;
    const hoverInfo = hoverBox ? describeBox(hovered, hoverBox) : null;
    const hoverKey = JSON.stringify([hoverBox, hoverInfo, viewport]);
    if (hoverKey !== state.keys.hover) {
      state.keys.hover = hoverKey;
      overlay.renderHover(hoverBox && { box: hoverBox, ...hoverInfo }, viewport);
    }

    const lines = state.alt && selBox && hoverBox ? G.measure(selBox.rect, hoverBox.rect) : null;
    const measureKey = JSON.stringify(lines);
    if (measureKey !== state.keys.measure) {
      state.keys.measure = measureKey;
      overlay.renderMeasure(lines);
    }

    if (state.changesDirty) {
      state.changesDirty = false;
      panel.setChanges(store.list(), store.canUndo, store.canRedo);
    }
  }

  // ------------------------------------------------------------------------

  build();
  Y.toggle = () => (state.active ? deactivate() : activate());
  loadSettings();
  activate();
})();
