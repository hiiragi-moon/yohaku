/*
 * The floating panel: selected element, box diagram with eight number
 * fields, gap, step, the copy / undo toolbar with the list of changes,
 * and the shortcuts.
 *
 * Nothing here moves once it is on screen: fields exist before anything is
 * selected, the toolbar sits above the list that grows, and labels that
 * change ("Copy CSS" → "Copied") live in a button of fixed width.
 *
 * Built with DOM calls only. All styling is in ui/panel.css.
 */
(() => {
  'use strict';
  const Y = (globalThis.__yohaku ||= {});
  const G = Y.geometry;
  const t = (key, subs) => Y.t(key, subs);
  const COPIED_MS = 2000;
  const STEPS = [1, 4, 8];

  function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === false || value == null) continue;
      if (key === 'class') el.className = value;
      else if (key === 'text') el.textContent = value;
      else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
      else el.setAttribute(key, value === true ? '' : value);
    }
    el.append(...children.flat(Infinity).filter(Boolean));
    return el;
  }

  function iconButton(action, icon, label, onclick) {
    return h('button', { type: 'button', class: 'yk-icon-btn', 'data-action': action, title: label, 'aria-label': label, onclick }, Y.icon(icon));
  }

  const kindOfProp = (prop) => (prop.endsWith('gap') ? 'gap' : prop.split('-')[0]);
  const tidy = (value) => (/^-?[\d.]+px$/.test(value) ? G.formatPx(G.px(value)) : value);

  function create(root, opts) {
    const fields = new Map();

    function field(prop) {
      const kind = kindOfProp(prop);
      const input = h('input', {
        class: 'yk-field',
        type: 'text',
        inputmode: 'decimal',
        autocomplete: 'off',
        spellcheck: 'false',
        disabled: true,
        'data-prop': prop,
        'data-side': kind === 'gap' ? null : prop.split('-')[1],
        'aria-label': prop,
        title: prop,
      });
      const mods = (e) => ({ alt: e.altKey, shift: e.shiftKey });
      let dirty = false;
      let shown = '';

      const commit = (e) => {
        if (!dirty) return true;
        const value = G.parseInput(input.value, { allowNegative: kind === 'margin' });
        if (value === null) {
          input.setAttribute('aria-invalid', 'true');
          return false;
        }
        dirty = false;
        opts.onCommit(prop, value, e ? mods(e) : {});
        return true;
      };
      const revert = () => {
        dirty = false;
        input.value = shown;
        input.removeAttribute('aria-invalid');
      };

      input.addEventListener('focus', () => input.select());
      input.addEventListener('input', () => {
        dirty = true;
        input.removeAttribute('aria-invalid');
      });
      input.addEventListener('blur', () => {
        if (!commit()) revert();
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          // Enter with a modifier applies the shown value to the other sides too.
          if (!dirty && (e.altKey || e.shiftKey)) dirty = true;
          if (commit(e)) input.select();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          revert();
          input.blur();
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          if (!commit()) revert();
          opts.onNudge(prop, e.key === 'ArrowUp' ? 1 : -1, mods(e));
        }
      });

      fields.set(prop, {
        input,
        set(text, enabled) {
          shown = text;
          input.disabled = !enabled;
          const editing = dirty && root.getRootNode().activeElement === input;
          if (!editing && input.value !== text) {
            input.value = text;
            if (root.getRootNode().activeElement === input) input.select();
          }
        },
      });
      return input;
    }

    // Header ------------------------------------------------------------
    const pickBtn = iconButton('pick', 'cursor', t('pick'), () => opts.onPick());
    pickBtn.setAttribute('aria-pressed', 'true');
    const layersBtn = iconButton('layers', 'layers', t('layers'), () => opts.onLayers());
    layersBtn.setAttribute('aria-pressed', 'true');
    const helpBtn = iconButton('help', 'keyboard', t('shortcuts'), () => toggleHelp());
    helpBtn.setAttribute('aria-expanded', 'false');
    const collapseBtn = iconButton('collapse', 'chevronUp', t('collapse'), () => setCollapsed(!panel.hasAttribute('data-collapsed')));
    collapseBtn.setAttribute('aria-expanded', 'true');
    const closeBtn = iconButton('close', 'dismiss', t('close'), () => opts.onClose());

    const header = h(
      'header',
      { class: 'yk-panel__header' },
      h('h1', { class: 'yk-panel__title' }, Y.mark(), h('span', { text: 'Yohaku' })),
      pickBtn,
      layersBtn,
      helpBtn,
      collapseBtn,
      closeBtn,
    );

    // Selection and box diagram ------------------------------------------
    const name = h('div', { class: 'yk-selection__name', 'data-empty': true, text: t('noSelection') });
    const parentBtn = iconButton('parent', 'arrowUp', t('selectParent'), () => opts.onParent());
    parentBtn.disabled = true;

    const content = h('div', { class: 'yk-box__content' });
    const box = h(
      'div',
      { class: 'yk-box yk-box--margin', role: 'group', 'aria-label': 'margin' },
      h('span', { class: 'yk-box__label', text: 'margin' }),
      G.SIDES.map((side) => field(`margin-${side}`)),
      h(
        'div',
        { class: 'yk-box yk-box--padding', role: 'group', 'aria-label': 'padding' },
        h('span', { class: 'yk-box__label', text: 'padding' }),
        G.SIDES.map((side) => field(`padding-${side}`)),
        content,
      ),
    );

    const gapRow = h(
      'div',
      { class: 'yk-row', role: 'group', 'aria-label': 'gap' },
      h('span', { class: 'yk-row__label yk-row__label--gap', text: 'gap' }),
      h('label', { class: 'yk-inline-field' }, h('span', { text: t('gapRow') }), field('row-gap')),
      h('label', { class: 'yk-inline-field' }, h('span', { text: t('gapColumn') }), field('column-gap')),
    );

    // One arrow icon, turned by CSS. Shift moves by the fine step, as it does on the keyboard.
    const moveButton = (name, dx, dy) => {
      const button = iconButton(`move-${name}`, 'arrowUp', t(`move_${name}`), (e) => opts.onMove(dx, dy, e.shiftKey));
      button.disabled = true;
      return button;
    };
    const moveButtons = [moveButton('left', -1, 0), moveButton('up', 0, -1), moveButton('down', 0, 1), moveButton('right', 1, 0)];
    const moveResetBtn = iconButton('move-reset', 'reset', t('moveReset'), () => opts.onMoveReset());
    moveResetBtn.disabled = true;
    const moveRow = h(
      'div',
      { class: 'yk-row', role: 'group', 'aria-label': t('position') },
      h('span', { class: 'yk-row__label', text: t('position') }),
      moveButtons,
      moveResetBtn,
    );

    const stepOptions = STEPS.map((step) =>
      h('button', {
        type: 'button',
        class: 'yk-segment__option',
        role: 'radio',
        'aria-checked': 'false',
        tabindex: '-1',
        'data-step': step,
        text: String(step),
        onclick: () => opts.onStep(step),
      }),
    );
    const segment = h('div', { class: 'yk-segment', role: 'radiogroup', 'aria-label': t('step') }, stepOptions);
    segment.addEventListener('keydown', (e) => {
      const dir = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!dir) return;
      e.preventDefault();
      const current = stepOptions.findIndex((o) => o.getAttribute('aria-checked') === 'true');
      const next = stepOptions[(current + dir + stepOptions.length) % stepOptions.length];
      opts.onStep(Number(next.dataset.step));
      next.focus();
    });
    const stepRow = h('div', { class: 'yk-row' }, h('span', { class: 'yk-row__label', text: t('step') }), segment);

    const main = h(
      'div',
      { class: 'yk-section' },
      h('div', { class: 'yk-selection' }, name, parentBtn),
      box,
      gapRow,
      moveRow,
      stepRow,
    );

    // Shortcuts ----------------------------------------------------------
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    const ALT = mac ? '⌥' : 'Alt';
    const SHIFT = mac ? '⇧' : 'Shift';
    const MOD = mac ? '⌘' : 'Ctrl';
    const drag = t('helpDragWord');
    const hover = t('helpHoverWord');
    const shortcuts = [
      [drag, t('helpDrag')],
      [`${ALT} + ${drag}`, t('helpDragAlt')],
      [`${ALT} + ${SHIFT} + ${drag}`, t('helpDragAll')],
      [`${SHIFT} + ${drag}`, t('helpDragFine')],
      [t('helpClickWord'), t('helpClick')],
      [t('helpDoubleWord'), t('helpDouble')],
      [`${MOD} + ${t('helpClickWord')}`, t('helpDeep')],
      [`${SHIFT} + ${t('helpClickWord')}`, t('helpAdd')],
      [t('helpMoveKeys'), t('helpMove')],
      [`${ALT} + ${hover}`, t('helpMeasure')],
      ['M / P', t('helpFocus')],
      [`Enter / ${SHIFT} + Enter`, t('helpTree')],
      [`Tab / ${SHIFT} + Tab`, t('helpSiblings')],
      [`${MOD} + Z / ${MOD} + ${SHIFT} + Z`, t('helpUndo')],
      ['Esc', t('helpEscape')],
    ];
    const help = h(
      'div',
      { class: 'yk-section', hidden: true },
      h('dl', { class: 'yk-keys' }, shortcuts.map(([keys, text]) => [h('dt', { text: keys }), h('dd', { text })])),
    );

    function toggleHelp() {
      help.hidden = !help.hidden;
      helpBtn.setAttribute('aria-expanded', String(!help.hidden));
      if (help.hidden) return;
      setCollapsed(false);
      help.scrollIntoView({ block: 'nearest' });
    }

    // Changes ------------------------------------------------------------
    const undoBtn = iconButton('undo', 'undo', t('undo'), () => opts.onUndo());
    const redoBtn = iconButton('redo', 'redo', t('redo'), () => opts.onRedo());
    const resetBtn = iconButton('reset-all', 'discard', t('resetAll'), () => opts.onResetAll());
    const list = h('ul', { class: 'yk-changes', hidden: true });
    const copyIcon = h('span', { class: 'yk-button__icon' }, Y.icon('copy'));
    const copyLabel = h('span', { text: t('copyCss') });
    const copyBtn = h('button', { type: 'button', class: 'yk-button', 'data-action': 'copy', disabled: true, onclick: () => opts.onCopy() }, copyIcon, copyLabel);

    // The toolbar comes first so that it stays put while the list below it grows.
    const changes = h('div', { class: 'yk-section', role: 'group', 'aria-label': t('changes') }, h('div', { class: 'yk-row' }, copyBtn, undoBtn, redoBtn, resetBtn), list);

    const status = h('div', { class: 'yk-sr-only', role: 'status', 'aria-live': 'polite' });
    const body = h('div', { class: 'yk-panel__body' }, main, changes, help);
    const panel = h('section', { class: 'yk-panel', role: 'region', 'aria-label': 'Yohaku' }, header, body, status);
    root.append(panel);

    function setCollapsed(collapsed) {
      panel.toggleAttribute('data-collapsed', collapsed);
      collapseBtn.setAttribute('aria-expanded', String(!collapsed));
      collapseBtn.replaceChildren(Y.icon(collapsed ? 'chevronDown' : 'chevronUp'));
      const label = t(collapsed ? 'expand' : 'collapse');
      collapseBtn.title = label;
      collapseBtn.setAttribute('aria-label', label);
    }

    // Dragging the panel by its header -----------------------------------
    const docked = () => panel.getBoundingClientRect().width >= root.clientWidth;

    function setPosition(pos) {
      if (!pos) return;
      panel.style.setProperty('--yk-panel-x', `${Math.round(pos.x)}px`);
      panel.style.setProperty('--yk-panel-y', `${Math.round(pos.y)}px`);
      panel.classList.add('yk-panel--moved');
    }

    header.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button') || docked()) return;
      e.preventDefault();
      const start = panel.getBoundingClientRect();
      const origin = { x: e.clientX, y: e.clientY };
      let pos = null;
      header.setPointerCapture(e.pointerId);
      panel.toggleAttribute('data-moving', true);

      const move = (ev) => {
        pos = {
          x: Math.min(Math.max(0, start.left + ev.clientX - origin.x), root.clientWidth - start.width),
          y: Math.min(Math.max(0, start.top + ev.clientY - origin.y), root.clientHeight - header.offsetHeight),
        };
        setPosition(pos);
      };
      const end = () => {
        header.removeEventListener('pointermove', move);
        header.removeEventListener('pointerup', end);
        header.removeEventListener('pointercancel', end);
        panel.removeAttribute('data-moving');
        if (pos) opts.onMoved(pos);
      };
      header.addEventListener('pointermove', move);
      header.addEventListener('pointerup', end);
      header.addEventListener('pointercancel', end);
    });

    let changesKey = '';
    let copiedTimer = 0;

    return {
      setPosition,

      /** sel: null, or { label, contentSize, hasParent, values: { prop: number }, gapEnabled } */
      setSelection(sel) {
        const label = !sel ? t('noSelection') : sel.count > 1 ? t('multiSelected', [String(sel.count)]) : sel.label;
        name.textContent = label;
        name.title = sel ? label : '';
        name.toggleAttribute('data-empty', !sel);
        content.textContent = sel ? sel.contentSize : '';
        parentBtn.disabled = !sel || !sel.hasParent;
        gapRow.title = sel && !sel.gapEnabled ? t('gapHint') : '';
        for (const button of moveButtons) button.disabled = !sel;
        moveResetBtn.disabled = !sel || !sel.moved;
        for (const [prop, f] of fields) {
          const enabled = !!sel && (kindOfProp(prop) !== 'gap' || sel.gapEnabled);
          f.set(sel ? G.formatPx(sel.values[prop]) : '', enabled);
        }
      },

      setChanges(items, canUndo, canRedo) {
        undoBtn.disabled = !canUndo;
        redoBtn.disabled = !canRedo;
        resetBtn.disabled = items.length === 0;
        copyBtn.disabled = items.length === 0;
        list.hidden = items.length === 0;

        const rows = items.map((item) => ({
          el: item.el,
          label: Y.selector.describe(item.el),
          props: item.props.map((p) => ({ prop: p.prop, text: `${tidy(p.was)} → ${tidy(p.now)}` })),
        }));
        const key = JSON.stringify(rows.map((r) => [r.label, r.props]));
        if (key === changesKey) return;
        changesKey = key;
        list.replaceChildren(
          ...rows.map((row) =>
            h(
              'li',
              { class: 'yk-change' },
              h(
                'button',
                { type: 'button', class: 'yk-change__select', title: t('selectChanged'), onclick: () => opts.onSelectItem(row.el) },
                h('span', { class: 'yk-change__name', text: row.label }),
                row.props.map((p) =>
                  h('span', { class: 'yk-change__prop', 'data-kind': kindOfProp(p.prop) }, h('span', { class: 'yk-change__key', text: p.prop }), h('span', { text: p.text })),
                ),
              ),
              iconButton('reset-item', 'reset', t('resetOne'), () => opts.onResetItem(row.el)),
            ),
          ),
        );
      },

      setStep(step) {
        for (const option of stepOptions) {
          const on = Number(option.dataset.step) === step;
          option.setAttribute('aria-checked', String(on));
          option.tabIndex = on ? 0 : -1;
        }
      },

      setLayers(on) {
        layersBtn.setAttribute('aria-pressed', String(on));
      },

      setPick(on) {
        pickBtn.setAttribute('aria-pressed', String(on));
      },

      focusField(prop) {
        const f = fields.get(prop);
        if (!f || f.input.disabled) return;
        setCollapsed(false);
        f.input.focus();
      },

      blur() {
        root.getRootNode().activeElement?.blur?.();
      },

      /** Confirm the copy on the button itself, and announce it. */
      flashCopied(ok) {
        const text = t(ok ? 'copied' : 'copyFailed');
        status.textContent = text;
        copyLabel.textContent = text;
        copyIcon.replaceChildren(Y.icon(ok ? 'checkmark' : 'copy'));
        clearTimeout(copiedTimer);
        copiedTimer = setTimeout(() => {
          copyLabel.textContent = t('copyCss');
          copyIcon.replaceChildren(Y.icon('copy'));
          status.textContent = '';
        }, COPIED_MS);
      },
    };
  }

  Y.panel = { create };
})();
