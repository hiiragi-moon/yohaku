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
  /** How close, in screen px, a dragged element must come to a line to stop on it. */
  const SNAP_DISTANCE = 6;
  const MAX_SNAP_TARGETS = 80;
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
    /** Selected elements; the last one is the primary, which the panel and the handles show. */
    selection: [],
    /** The layer the last selection sat in. A click picks the element at this depth. */
    scope: null,
    /** What the last press on the page did: 'select', 'inside' or 'clear'. */
    press: null,
    hovered: null,
    layerHover: null,
    layers: true,
    alt: false,
    drag: null,
    move: null,
    quiet: null,
    frame: 0,
    changesDirty: true,
    keys: { selection: null, hover: null, measure: null },
  };
  const primary = () => state.selection[state.selection.length - 1] ?? null;
  let host;
  let shadow;
  let root;
  let overlay;
  let panel;
  let layers;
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
      onLayers: () => setLayers(!state.layers),
      onCommit: (prop, value, mods) => applyField(prop, value, mods, null),
      onNudge: nudgeField,
      onStep: setStep,
      onMove: nudgeMove,
      onMoveReset: resetMove,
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
    layers = Y.layers.create(root, {
      onSelect: (el, add) => select(el, { add, reveal: true }),
      onHover: (el) => {
        state.layerHover = el;
      },
    });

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
    [window, 'pointercancel', endMove, { capture: true }],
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
    layers.setOpen(state.layers);
    state.keys = { selection: null, hover: null, measure: null };
    state.changesDirty = true;
    state.frame = requestAnimationFrame(tick);
  }

  function deactivate() {
    if (!state.active) return;
    state.active = false;
    endDrag(true);
    endMove();
    cancelAnimationFrame(state.frame);
    for (const [target, type, fn, options] of listeners) target.removeEventListener(type, fn, options);
    state.hovered = null;
    state.layerHover = null;
    state.alt = false;
    layers.setOpen(false);
    host.remove();
  }

  // Settings ---------------------------------------------------------------

  const storage = globalThis.chrome?.storage?.local;

  async function loadSettings() {
    try {
      const saved = (await storage?.get(SETTINGS_KEY))?.[SETTINGS_KEY];
      if (!saved) return;
      if ([1, 4, 8].includes(saved.step)) setStep(saved.step, false);
      if (saved.layers === false) setLayers(false, false);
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
      storage?.set({ [SETTINGS_KEY]: { step: state.step, panel: state.panelPos, layers: state.layers } })?.catch(() => {});
    } catch {
      // Settings are a convenience; editing still works.
    }
  }

  function setStep(step, save = true) {
    state.step = step;
    panel.setStep(step);
    if (save) saveSettings();
  }

  function setLayers(on, save = true) {
    state.layers = on;
    panel.setLayers(on);
    if (state.active) layers.setOpen(on);
    if (!on) state.layerHover = null;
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
  // Layers work the way they do in Figma: a click picks the element at the
  // depth you are working at, a double click goes one layer down, and
  // Ctrl / Cmd + click goes straight to the innermost element.

  const parentOf = (el) => {
    if (el.parentElement) return el.parentElement === document.documentElement ? null : el.parentElement;
    const rootNode = el.getRootNode();
    return rootNode instanceof ShadowRoot ? rootNode.host : null;
  };

  /** True when `el` is `ancestor` or sits inside it, shadow trees included. */
  function within(el, ancestor) {
    for (let n = el; n; n = parentOf(n)) {
      if (n === ancestor) return true;
    }
    return false;
  }

  /** The element on the way from `ancestor` down to `el` that is a child of `ancestor`. */
  function childToward(el, ancestor) {
    let n = el;
    while (n && parentOf(n) !== ancestor) n = parentOf(n);
    return n;
  }

  /** A box that fills the window cannot be seen as a layer, so a click looks inside it. */
  function fillsWindow(el) {
    if (el === document.body) return true;
    const r = el.getBoundingClientRect();
    return r.left <= 0 && r.top <= 0 && r.right >= root.clientWidth && r.bottom >= root.clientHeight;
  }

  /** What a click on `el` selects. */
  function layerAt(el, deep) {
    if (!el || deep) return el;
    // The nearest layer we have been working in that holds the click decides the depth.
    for (let scope = state.scope?.isConnected ? state.scope : null; scope; scope = parentOf(scope)) {
      if (el === scope || !within(el, scope)) continue;
      const child = childToward(el, scope);
      if (!fillsWindow(child)) return child;
      break;
    }
    const chain = [];
    for (let n = el; n; n = parentOf(n)) chain.unshift(n);
    return chain.find((n) => !fillsWindow(n)) ?? el;
  }

  function select(el, { reveal = false, add = false } = {}) {
    if (!el) state.selection = [];
    else if (!add) state.selection = [el];
    else if (state.selection.includes(el)) state.selection = state.selection.filter((s) => s !== el);
    else state.selection = [...state.selection, el];
    const last = primary();
    if (last) state.scope = parentOf(last);
    if (el && reveal) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function move(direction) {
    const current = primary();
    if (!current) return;
    let next = null;
    if (direction === 'parent') {
      next = parentOf(current);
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

  const takesGap = (el) => /flex|grid/.test(getComputedStyle(el).display);

  /** Every edit goes to all selected elements. */
  function setOnSelection(els, prop, value) {
    for (const el of els) {
      if (!GAP_PROPS.includes(prop) || takesGap(el)) store.set(el, prop, value);
    }
  }

  function applyField(prop, value, mods, key) {
    if (!state.selection.length) return;
    store.begin(key);
    for (const p of propsFor(prop, mods)) setOnSelection(state.selection, p, value);
    store.commit();
  }

  function nudgeField(prop, direction, mods) {
    const el = primary();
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

  // A page transition on the property being dragged would make it lag behind the pointer.
  function freeze(els) {
    return els.map((el) => {
      const saved = { el, value: el.style.getPropertyValue('transition'), priority: el.style.getPropertyPriority('transition') };
      el.style.setProperty('transition', 'none', 'important');
      return saved;
    });
  }

  function thaw(saved) {
    for (const { el, value, priority } of saved ?? []) {
      if (value) el.style.setProperty('transition', value, priority);
      else el.style.removeProperty('transition');
    }
  }

  // Dragging a handle ------------------------------------------------------

  function onHandleDown(e, kind, side, handle) {
    const el = primary();
    if (e.button !== 0 || !el || state.drag) return;
    e.preventDefault();
    panel.blur();
    const box = readBox(el);
    state.drag = {
      els: state.selection.slice(),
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
      transitions: null,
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
      d.transitions = freeze(d.els);
    }
    const mods = { alt: e.altKey, shift: e.shiftKey };
    const step = G.effectiveStep(state.step, mods.shift && !mods.alt);
    const value = G.dragValue({ kind: d.kind, side: d.side, start: d.start, dx, dy, scaleX: d.scaleX, scaleY: d.scaleY, step });
    const sides = G.affectedSides(d.side, mods);

    for (const side of G.SIDES) {
      const prop = propOf(d.kind, side);
      if (sides.includes(side)) {
        setOnSelection(d.els, prop, value);
        d.touched.add(side);
      } else if (d.touched.delete(side)) {
        // The modifier was released mid-drag: this side goes back to where it started.
        for (const el of d.els) store.rollback(el, prop);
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
      thaw(d.transitions);
      store.commit();
    } else if (!cancelled) {
      // A click without a drag: jump to that number in the panel.
      panel.focusField(propOf(d.kind, d.side));
    }
  }

  // Moving the selection ---------------------------------------------------
  // Pressing on the selection and dragging shifts it with `translate`, which
  // leaves the layout around it alone. The drag stops where an edge or centre
  // lines up with a neighbour or the parent, and a guide shows the line.

  const readTranslate = (el) => G.parseTranslate(getComputedStyle(el).translate);

  /** The selection without elements that sit inside another selected one: those move with it. */
  const movable = () => state.selection.filter((el) => !state.selection.some((other) => other !== el && within(el, other)));

  function writeTranslate(el, start, next) {
    if (next.x === start.x && next.y === start.y) store.rollback(el, 'translate');
    else store.set(el, 'translate', G.formatTranslate(next));
  }

  /** Boxes the moving elements can line up with: their parents and their siblings. */
  function snapTargets(els) {
    const out = [];
    for (const parent of new Set(els.map(parentOf))) {
      if (!parent) continue;
      for (const el of [parent, ...parent.children]) {
        if (out.length >= MAX_SNAP_TARGETS) return out;
        if (els.includes(el) || !hasBox(el)) continue;
        const r = el.getBoundingClientRect();
        out.push({ left: r.left, top: r.top, width: r.width, height: r.height });
      }
    }
    return out;
  }

  function beginMove(e) {
    const els = movable();
    const items = els.map((el) => {
      const box = readBox(el);
      return { el, start: readTranslate(el), rect: box.rect, scaleX: box.scaleX, scaleY: box.scaleY };
    });
    state.move = {
      items,
      startX: e.clientX,
      startY: e.clientY,
      rect: G.union(items.map((item) => item.rect)),
      // Lines are in screen px, so snapping is for elements that are not scaled.
      targets: items.every((item) => item.scaleX === 1 && item.scaleY === 1) ? snapTargets(els) : [],
      moved: false,
      transitions: null,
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
      m.transitions = freeze(m.items.map((item) => item.el));
    }
    // Shift is for fine work: 1px steps and no snapping.
    const step = G.effectiveStep(state.step, e.shiftKey);
    const to = G.snapMove({ rect: m.rect, dx, dy, targets: e.shiftKey ? [] : m.targets, threshold: SNAP_DISTANCE, step });
    for (const item of m.items) {
      writeTranslate(item.el, item.start, { x: item.start.x + to.dx / item.scaleX, y: item.start.y + to.dy / item.scaleY });
    }
    overlay.renderGuides(to.guides);
  }

  function endMove() {
    const m = state.move;
    if (!m) return;
    state.move = null;
    overlay.renderGuides([]);
    if (!m.moved) return;
    thaw(m.transitions);
    store.commit();
  }

  function nudgeMove(dx, dy, shift) {
    const els = movable();
    if (!els.length) return;
    const step = G.effectiveStep(state.step, shift);
    store.begin(`move:${els.map(uid).join(',')}`);
    for (const el of els) {
      const start = readTranslate(el);
      store.set(el, 'translate', G.formatTranslate({ x: start.x + dx * step, y: start.y + dy * step }));
    }
    store.commit();
  }

  function resetMove() {
    store.begin();
    for (const el of state.selection) store.restore(el, 'translate');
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
    state.hovered = isOurs(e) ? null : layerAt(elementAt(e.clientX, e.clientY), e.ctrlKey || e.metaKey);
  }

  function onPointerLeave() {
    state.hovered = null;
  }

  function onBlocked(e) {
    if (!state.pick || isOurs(e) || e.button !== 0) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type === 'pointerup') endMove();
    if (e.type === 'dblclick') enterLayer(e);
    if (e.type !== 'pointerdown') return;
    // preventDefault keeps focus where it was, so commit a half-typed field first.
    panel.blur();
    const el = elementAt(e.clientX, e.clientY);
    const deep = e.ctrlKey || e.metaKey;
    if (!el) return;
    if (e.shiftKey) {
      // Shift adds to the selection, or takes away what is already in it.
      select(layerAt(el, deep), { add: true });
      state.press = 'select';
    } else if (deep) {
      select(el);
      state.press = 'select';
    } else if (state.selection.some((s) => within(el, s))) {
      beginMove(e);
      state.press = 'inside';
    } else if (state.selection.length) {
      // A click away from the selection clears it first; the next click selects.
      select(null);
      state.hovered = null;
      state.quiet = { x: e.clientX, y: e.clientY };
      state.press = 'clear';
    } else {
      select(layerAt(el, false));
      beginMove(e);
      state.press = 'select';
    }
  }

  /** A double click on the selection goes one layer down, toward the pointer. */
  function enterLayer(e) {
    const current = primary();
    const el = elementAt(e.clientX, e.clientY);
    if (state.press !== 'inside' || !current || !el || el === current || !within(el, current)) return;
    select(childToward(el, current));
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
      if (state.selection.length) select(null);
      else deactivate();
      return;
    }
    if (ours || mod || e.altKey || !state.selection.length) return;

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
    endMove();
  }

  // Frame loop -------------------------------------------------------------
  // Layout can change under us (our own edits, page scripts, scrolling), so the
  // overlays follow the elements every frame and only repaint when something moved.

  function tick() {
    state.frame = requestAnimationFrame(tick);
    if (state.selection.some((el) => !el.isConnected)) state.selection = state.selection.filter((el) => el.isConnected);
    if (state.hovered && !state.hovered.isConnected) state.hovered = null;
    if (state.layerHover && !state.layerHover.isConnected) state.layerHover = null;
    const viewport = { width: root.clientWidth, height: root.clientHeight };

    const selected = primary();
    const others = state.selection.slice(0, -1).map((el) => readBox(el).rect);
    const selBox = selected ? readBox(selected) : null;
    const selInfo = selBox ? describeBox(selected, selBox) : null;
    const moved = state.selection.some((el) => store.has(el, 'translate'));
    const selKey = JSON.stringify([selBox, selInfo, viewport, moved, others]);
    if (selKey !== state.keys.selection) {
      state.keys.selection = selKey;
      overlay.renderSelection(selBox && { box: selBox, ...selInfo }, viewport);
      overlay.renderOthers(others);
      panel.setSelection(
        selBox && {
          ...selInfo,
          count: state.selection.length,
          hasParent: state.selection.length === 1 && !!parentOf(selected),
          gapEnabled: selBox.gapEnabled,
          moved,
          values: {
            ...Object.fromEntries(['margin', 'padding'].flatMap((kind) => G.SIDES.map((side) => [propOf(kind, side), selBox[kind][side]]))),
            ...selBox.gap,
          },
        },
      );
    }
    layers.update(state.selection);

    const pointed = state.layerHover ?? state.hovered;
    const hovered = !state.drag && !state.move && !state.selection.includes(pointed) ? pointed : null;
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
