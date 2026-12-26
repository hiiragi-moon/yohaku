/*
 * Every edit to the page goes through this store: it writes inline styles,
 * remembers what was there before, and keeps the undo history.
 */
(() => {
  'use strict';
  const Y = (globalThis.__yohaku ||= {});
  const { formatPx, px } = Y.geometry;
  const COALESCE_MS = 1000;

  const readInline = (el, prop) => ({
    value: el.style.getPropertyValue(prop),
    priority: el.style.getPropertyPriority(prop),
  });

  function writeInline(el, prop, state) {
    if (state.value) el.style.setProperty(prop, state.value, state.priority);
    else el.style.removeProperty(prop);
  }

  const same = (a, b) => a.value === b.value && a.priority === b.priority;

  function create() {
    /** el -> Map(prop -> { inline, computed }) as they were before the first edit. */
    const baselines = new Map();
    const undoStack = [];
    const redoStack = [];
    const listeners = new Set();
    let gesture = null;

    const emit = () => listeners.forEach((fn) => fn());

    function ensureBaseline(el, prop) {
      let props = baselines.get(el);
      if (!props) baselines.set(el, (props = new Map()));
      if (!props.has(prop)) {
        props.set(prop, { inline: readInline(el, prop), computed: getComputedStyle(el).getPropertyValue(prop) });
      }
    }

    /** Forget properties that are back to their original inline state. */
    function prune(el) {
      const props = baselines.get(el);
      if (!props) return;
      for (const [prop, base] of props) {
        if (same(base.inline, readInline(el, prop))) props.delete(prop);
      }
      if (!props.size) baselines.delete(el);
    }

    function touch(el, prop) {
      let props = gesture.before.get(el);
      if (!props) gesture.before.set(el, (props = new Map()));
      if (!props.has(prop)) props.set(prop, readInline(el, prop));
    }

    /** Start a gesture. Everything until commit() becomes one undo step. */
    function begin(key = null) {
      if (!gesture) gesture = { key, before: new Map() };
    }

    /** Set one property to a px value, or to CSS text. Outside a gesture this is its own undo step. */
    function set(el, prop, value, { key = null } = {}) {
      const single = !gesture;
      if (single) begin(key);
      touch(el, prop);
      ensureBaseline(el, prop);
      el.style.setProperty(prop, typeof value === 'number' ? `${formatPx(value)}px` : value, 'important');
      if (single) commit();
      else emit();
    }

    /** Inside a gesture, put a property back to how it was when the gesture began. */
    function rollback(el, prop) {
      const before = gesture?.before.get(el)?.get(prop);
      if (!before) return;
      writeInline(el, prop, before);
      emit();
    }

    function commit() {
      const g = gesture;
      gesture = null;
      if (!g) return false;

      const entries = [];
      for (const [el, props] of g.before) {
        for (const [prop, before] of props) {
          const after = readInline(el, prop);
          if (!same(before, after)) entries.push({ el, prop, before, after });
        }
        prune(el);
      }

      if (entries.length) {
        const last = undoStack[undoStack.length - 1];
        const now = Date.now();
        if (g.key && last && last.key === g.key && now - last.time < COALESCE_MS) {
          // Repeated nudges of the same field collapse into one undo step.
          for (const entry of entries) {
            const prior = last.entries.find((e) => e.el === entry.el && e.prop === entry.prop);
            if (prior) prior.after = entry.after;
            else last.entries.push(entry);
          }
          last.time = now;
        } else {
          undoStack.push({ key: g.key, time: now, entries });
        }
        redoStack.length = 0;
      }
      emit();
      return entries.length > 0;
    }

    function replay(step, direction) {
      for (const entry of step.entries) {
        if (!entry.el.isConnected) continue;
        ensureBaseline(entry.el, entry.prop);
        writeInline(entry.el, entry.prop, entry[direction]);
      }
      for (const entry of step.entries) prune(entry.el);
    }

    function undo() {
      const step = undoStack.pop();
      if (!step) return false;
      step.key = null;
      replay(step, 'before');
      redoStack.push(step);
      emit();
      return true;
    }

    function redo() {
      const step = redoStack.pop();
      if (!step) return false;
      replay(step, 'after');
      undoStack.push(step);
      emit();
      return true;
    }

    function restoreAll(el) {
      for (const [prop, base] of baselines.get(el) ?? []) {
        touch(el, prop);
        writeInline(el, prop, base.inline);
      }
    }

    /** Put one property of an element back the way the page had it. Undoable. */
    function resetProp(el, prop) {
      const base = baselines.get(el)?.get(prop);
      if (!base) return false;
      begin();
      touch(el, prop);
      writeInline(el, prop, base.inline);
      return commit();
    }

    const has = (el, prop) => !!baselines.get(el)?.has(prop);

    /** Put one element back the way the page had it. Undoable. */
    function resetElement(el) {
      begin();
      restoreAll(el);
      return commit();
    }

    /** Put every edited element back. Undoable. */
    function resetAll() {
      begin();
      for (const el of Array.from(baselines.keys())) restoreAll(el);
      return commit();
    }

    /** Current edits: [{ el, props: [{ prop, was, now }] }] with computed values. */
    function list() {
      const out = [];
      for (const [el, props] of baselines) {
        if (!el.isConnected || !props.size) continue;
        const cs = getComputedStyle(el);
        out.push({
          el,
          props: Array.from(props, ([prop, base]) => ({ prop, was: base.computed, now: cs.getPropertyValue(prop) })),
        });
      }
      return out;
    }

    const tidy = (value) => (/^-?[\d.]+px$/.test(value) ? `${formatPx(px(value))}px` : value);

    /** The edits as a stylesheet, with the old value in a comment on each line. */
    function toCss() {
      return list()
        .map(({ el, props }) => {
          const lines = props.map((p) => `  ${p.prop}: ${tidy(p.now)}; /* ${tidy(p.was)} */`);
          return `${Y.selector.cssPath(el)} {\n${lines.join('\n')}\n}`;
        })
        .join('\n\n');
    }

    return {
      begin,
      set,
      rollback,
      commit,
      undo,
      redo,
      resetProp,
      has,
      resetElement,
      resetAll,
      list,
      toCss,
      get canUndo() {
        return undoStack.length > 0;
      },
      get canRedo() {
        return redoStack.length > 0;
      },
      subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    };
  }

  Y.store = { create };
})();
