/*
 * Naming elements: a short label for the UI and a CSS selector for the export.
 */
(() => {
  'use strict';
  const Y = (globalThis.__yohaku ||= {});
  const MAX_CLASSES = 2;

  const escape = (s) => (globalThis.CSS?.escape ? CSS.escape(s) : s);

  function classesOf(el) {
    return Array.from(el.classList ?? []).slice(0, MAX_CLASSES);
  }

  /** `tag#id.class.class`, for display. */
  function describe(el) {
    let out = el.localName;
    if (el.id) out += `#${el.id}`;
    for (const c of classesOf(el)) out += `.${c}`;
    return out;
  }

  function matchesOne(root, selector, el) {
    try {
      const found = root.querySelectorAll(selector);
      return found.length === 1 && found[0] === el;
    } catch {
      return false;
    }
  }

  /**
   * The shortest selector that matches only `el`: an id when there is one,
   * otherwise tag and classes, walking up through parents until it is unique.
   */
  function cssPath(el) {
    const root = el.getRootNode?.() ?? document;
    const parts = [];
    let node = el;

    while (node && node.nodeType === 1) {
      if (node.id && matchesOne(root, `#${escape(node.id)}`, node)) {
        parts.unshift(`#${escape(node.id)}`);
        break;
      }
      let part = node.localName;
      for (const c of classesOf(node)) part += `.${escape(c)}`;

      const parent = node.parentElement;
      let positional = false;
      if (parent) {
        const twins = Array.from(parent.children).filter((sib) => sib !== node && safeMatches(sib, part));
        if (twins.length) {
          const index = Array.from(parent.children).filter((sib) => sib.localName === node.localName).indexOf(node) + 1;
          part += `:nth-of-type(${index})`;
          positional = true;
        }
      }
      parts.unshift(part);
      // A position only means something next to its parent, so keep going one level.
      if (!positional && matchesOne(root, parts.join(' > '), el)) break;
      if (!parent || parent === document.documentElement) break;
      node = parent;
    }
    return parts.join(' > ');
  }

  function safeMatches(node, selector) {
    try {
      return node.matches(selector);
    } catch {
      return false;
    }
  }

  Y.selector = { describe, cssPath };
})();
