/*
 * The layers panel: the page's elements as a tree, the way a design tool
 * lists its layers. A row selects its element (Shift adds to the selection),
 * pointing at a row outlines the element on the page, and the chevron opens
 * a layer. The branch that holds the selection is open while it is selected,
 * so the list stays short; layers opened by hand stay open.
 *
 * Built with DOM calls only. All styling is in ui/layers.css.
 */
(() => {
  'use strict';
  const Y = (globalThis.__yohaku ||= {});
  const t = (key) => Y.t(key);
  const MAX_ROWS = 500;
  /** The page can change under us; the list catches up at most this often. */
  const REFRESH_MS = 400;

  function node(tag, className, attrs = {}) {
    const el = document.createElement(tag);
    el.className = className;
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  }

  function create(root, opts) {
    const host = root.getRootNode().host;
    const list = node('div', 'yk-layers__list', { role: 'tree', 'aria-label': t('layers') });
    const title = node('h2', 'yk-layers__title');
    title.textContent = t('layers');
    const panel = node('section', 'yk-layers', { role: 'region', 'aria-label': t('layers') });
    panel.hidden = true;
    panel.append(title, list);
    root.append(panel);

    /** Opened by hand, and opened because the selection is inside. */
    const pinned = new WeakSet();
    let holding = new Set();
    const open = { has: (el) => pinned.has(el) || holding.has(el) };
    let rows = new Map();
    let shown = [];
    let stale = true;
    let lastBuild = 0;

    const visible = (el) => el !== host && el.getClientRects().length > 0;
    const childrenOf = (el) => Array.from(el.children).filter(visible);
    const watcher = new MutationObserver(() => {
      stale = true;
    });

    function row(el, depth) {
      const kids = childrenOf(el).length > 0;
      const item = node('div', 'yk-layer-row', { role: 'treeitem', 'aria-level': String(depth + 1) });
      item.style.setProperty('--yk-depth', String(depth));
      if (kids) item.setAttribute('aria-expanded', String(open.has(el)));

      const toggle = node('button', 'yk-layer-row__toggle', { type: 'button', tabindex: '-1', 'aria-hidden': 'true' });
      toggle.disabled = !kids;
      if (kids) toggle.append(Y.icon('chevronRight'));
      toggle.addEventListener('click', () => {
        // Closing the branch that holds the selection is not possible; the chevron then pins it open.
        if (pinned.has(el)) pinned.delete(el);
        else pinned.add(el);
        build();
      });

      const select = node('button', 'yk-layer-row__select', { type: 'button' });
      select.textContent = Y.selector.describe(el);
      select.addEventListener('click', (e) => opts.onSelect(el, e.shiftKey));
      item.addEventListener('pointerenter', () => opts.onHover(el));
      item.append(toggle, select);
      return item;
    }

    function build() {
      stale = false;
      lastBuild = Date.now();
      rows = new Map();
      const walk = (el, depth) => {
        if (rows.size >= MAX_ROWS) return;
        rows.set(el, row(el, depth));
        if (open.has(el)) for (const child of childrenOf(el)) walk(child, depth + 1);
      };
      if (document.body) for (const child of childrenOf(document.body)) walk(child, 0);
      list.replaceChildren(...rows.values());
      mark();
    }

    function mark() {
      for (const [el, item] of rows) item.setAttribute('aria-selected', String(shown.includes(el)));
    }

    list.addEventListener('pointerleave', () => opts.onHover(null));

    return {
      setOpen(on) {
        panel.hidden = !on;
        watcher.disconnect();
        if (!on) return;
        stale = true;
        if (document.body) watcher.observe(document.body, { childList: true, subtree: true });
      },

      /** Called every frame with the selected elements; cheap when nothing changed. */
      update(selection) {
        if (panel.hidden) return;
        const changed = selection.length !== shown.length || selection.some((el, i) => el !== shown[i]);
        if (changed) {
          shown = selection.slice();
          holding = new Set();
          for (const el of shown) {
            for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) holding.add(n);
          }
          stale = true;
        }
        if (stale && (changed || Date.now() - lastBuild >= REFRESH_MS)) build();
        else if (changed) mark();
        if (changed) rows.get(shown[shown.length - 1])?.scrollIntoView({ block: 'nearest' });
      },
    };
  }

  Y.layers = { create };
})();
