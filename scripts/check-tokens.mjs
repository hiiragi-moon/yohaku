#!/usr/bin/env node
/*
 * Design lint. Fails when a design value is written by hand instead of coming
 * from extension/ui/tokens.css, or when the UI breaks one of the rules in
 * DESIGN.md that a script can check.
 *
 *   npm run lint:tokens
 *
 * What it checks
 *   ui/*.css (except tokens.css)
 *     - no raw lengths, colours, durations or shadows: use var(--yk-…)
 *     - font-size, line-height, font-weight, border-radius, z-index, opacity
 *       and gap/margin/padding take tokens or keywords only
 *     - no custom properties are defined outside tokens.css
 *     - every var(--yk-…) exists in tokens.css
 *     - @media lengths are Fluent 2 breakpoints
 *     - no stripe down the left edge (border-left, border-inline-start)
 *     - one loading placeholder at most: .yk-skeleton
 *   ui/tokens.css
 *     - spacing, radius, type and size tokens stay on the Fluent 2 ramps / 4px grid
 *   content/*.js, background.js
 *     - no colour or length literals
 *     - element.style may only set geometry (transform, width, height)
 *     - no dialogs: no <dialog>, showModal, role="dialog", alert/confirm/prompt
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const UI_DIR = join(ROOT, 'extension/ui');
const JS_FILES = [
  ...readdirSync(join(ROOT, 'extension/content')).filter((f) => f.endsWith('.js')).map((f) => join(ROOT, 'extension/content', f)),
  join(ROOT, 'extension/background.js'),
];

// Fluent 2 ramps (@fluentui/tokens). tokens.css may only use these values.
const SPACING = [0, 2, 4, 6, 8, 10, 12, 16, 20, 24, 32];
const RADIUS = [0, 2, 4, 6, 8, 12, 16, 24, 32, 40, 10000];
const FONT_SIZE = [10, 12, 14, 16, 20, 24, 28, 32, 40, 68];
const LINE_HEIGHT = [14, 16, 20, 22, 28, 32, 36, 40, 52, 92];
const STROKE = [1, 2, 3, 4];
const GRID = 4;
// Fluent 2 window classes: small 320, medium 480, large 640, x-large 1024, xx-large 1366, xxx-large 1920.
const BREAKPOINTS = [320, 479, 480, 639, 640, 1023, 1024, 1365, 1366, 1919, 1920];
/** Set at runtime by panel.js while the panel is dragged; geometry, not design. */
/** Set from JS: where the panel was dragged to, and how deep a row sits in the layer tree. */
const RUNTIME_VARS = ['--yk-panel-x', '--yk-panel-y', '--yk-depth'];
const GEOMETRY_STYLE = ['transform', 'width', 'height'];
const STYLE_SET_PROPERTY = [...RUNTIME_VARS, 'transition'];

const TOKEN_ONLY = /^(font-size|line-height|font-weight|border(-[a-z]+)*-radius|z-index|opacity|gap|row-gap|column-gap|(margin|padding)(-[a-z]+)?|letter-spacing)$/;
const LENGTH = /(?<![\w-])-?\d*\.?\d+(px|rem|em|pt|pc|cm|mm|in|vh|vw|vmin|vmax|ch|ex)\b/g;
const DURATION = /(?<![\w-])\d*\.?\d+m?s\b/g;
const HEX = /#[0-9a-f]{3,8}\b/gi;
const COLOR_FN = /\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/gi;
const NAMED = /\b(white|black|red|green|blue|gray|grey|orange|yellow|purple|pink|navy|teal|silver|gold)\b/gi;

const SIDE_STRIPE = /^border-(left|inline-start)(-|$)/;
/** Loading placeholders: one class for the whole UI. */
const SKELETON_CLASS = /\.([\w-]*(?:skeleton|shimmer|placeholder|loading)[\w-]*)/gi;
const ONE_SKELETON = 'yk-skeleton';
const MODAL = [
  [/\bshowModal\s*\(/, 'showModal()'],
  [/['"`]dialog['"`]/, 'a <dialog> element or role="dialog"'],
  [/['"`]alertdialog['"`]/, 'role="alertdialog"'],
  [/aria-modal/, 'aria-modal'],
  [/(?<![\w.$])(alert|confirm|prompt)\s*\(/, 'alert() / confirm() / prompt()'],
];

const problems = [];
const report = (file, line, message) => problems.push(`${relative(ROOT, file)}:${line}  ${message}`);

/** Blank out comments but keep line numbers. */
const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));

function declarations(text) {
  const out = [];
  const re = /(^|[;{}])\s*(--[\w-]+|[a-z-]+)\s*:\s*([^;{}]+)(?=[;}])/gi;
  let m;
  while ((m = re.exec(text))) {
    const line = text.slice(0, m.index + m[0].indexOf(m[2])).split('\n').length;
    out.push({ prop: m[2].toLowerCase(), value: m[3].trim(), line });
  }
  return out;
}

// tokens.css ------------------------------------------------------------------

const tokensFile = join(UI_DIR, 'tokens.css');
const tokenDecls = declarations(stripComments(readFileSync(tokensFile, 'utf8')));
const tokens = new Map(tokenDecls.map((d) => [d.prop, d.value]));

const rampFor = (name) => {
  if (name.startsWith('--yk-spacing-')) return ['spacing ramp', SPACING];
  if (name.startsWith('--yk-radius-')) return ['radius ramp', RADIUS];
  if (name.startsWith('--yk-font-size-')) return ['type ramp', FONT_SIZE];
  if (name.startsWith('--yk-line-height-')) return ['line-height ramp', LINE_HEIGHT];
  if (name.startsWith('--yk-stroke-')) return ['stroke ramp', STROKE];
  return null;
};

for (const { prop, value, line } of tokenDecls) {
  if (!prop.startsWith('--yk-')) report(tokensFile, line, `token names start with --yk-: ${prop}`);
  const number = /^(-?\d*\.?\d+)px$/.exec(value)?.[1];
  const ramp = rampFor(prop);
  if (ramp) {
    if (number === undefined || !ramp[1].includes(Number(number))) report(tokensFile, line, `${prop}: ${value} is not on the Fluent 2 ${ramp[0]} (${ramp[1].join(', ')})`);
  } else if (prop.startsWith('--yk-size-') && (number === undefined || (Number(number) % GRID !== 0 && !SPACING.includes(Number(number))))) {
    report(tokensFile, line, `${prop}: ${value} is off the ${GRID}px grid`);
  }
}

// Component stylesheets -------------------------------------------------------

const used = new Set();

for (const name of readdirSync(UI_DIR).filter((f) => f.endsWith('.css') && f !== 'tokens.css')) {
  const file = join(UI_DIR, name);
  const text = stripComments(readFileSync(file, 'utf8'));

  for (const m of text.matchAll(/@media([^{]+)\{/g)) {
    const line = text.slice(0, m.index).split('\n').length;
    for (const length of m[1].matchAll(LENGTH)) {
      const n = parseFloat(length[0]);
      if (!length[0].endsWith('px') || !BREAKPOINTS.includes(n)) report(file, line, `@media ${length[0]} is not a Fluent 2 breakpoint (${BREAKPOINTS.join(', ')})`);
    }
  }

  for (const m of text.matchAll(SKELETON_CLASS)) {
    if (m[1] !== ONE_SKELETON) report(file, text.slice(0, m.index).split('\n').length, `.${m[1]} — the UI has one loading placeholder, .${ONE_SKELETON}`);
  }

  for (const { prop, value, line } of declarations(text.replace(/@media[^{]+\{/g, (m) => `${' '.repeat(m.length - 1)}{`))) {
    if (SIDE_STRIPE.test(prop)) report(file, line, `${prop} — no coloured stripe down the left edge; show state with text or a dot`);
    if (prop.startsWith('--')) {
      report(file, line, `custom properties are defined in tokens.css only: ${prop}`);
      continue;
    }
    for (const ref of value.matchAll(/var\(\s*(--[\w-]+)/g)) {
      used.add(ref[1]);
      if (!tokens.has(ref[1]) && !RUNTIME_VARS.includes(ref[1])) report(file, line, `unknown token ${ref[1]}`);
    }
    const bare = value.replace(/var\([^()]*\)/g, 'VAR');
    for (const m of bare.matchAll(LENGTH)) report(file, line, `${prop}: raw length ${m[0]} — use a --yk-spacing / --yk-size token`);
    for (const m of bare.matchAll(DURATION)) report(file, line, `${prop}: raw duration ${m[0]} — use a --yk-duration token`);
    for (const m of bare.matchAll(HEX)) report(file, line, `${prop}: raw colour ${m[0]} — use a --yk-color token`);
    for (const m of bare.matchAll(COLOR_FN)) report(file, line, `${prop}: raw colour ${m[0]}…) — use a --yk-color token`);
    if (/color|background|border|outline|shadow|fill|stroke/.test(prop)) {
      for (const m of bare.matchAll(NAMED)) report(file, line, `${prop}: named colour ${m[0]} — use a --yk-color token`);
    }
    if (TOKEN_ONLY.test(prop) && /(?<![\w-])\d*\.?\d*[1-9]\d*(?![\w%])/.test(bare.replace(/calc\([^)]*\)/g, ''))) {
      report(file, line, `${prop}: ${value} — this property takes a token, not a number`);
    }
  }
}

// Scripts ---------------------------------------------------------------------

for (const file of JS_FILES) {
  const lines = stripComments(readFileSync(file, 'utf8')).split('\n');
  lines.forEach((text, i) => {
    const line = i + 1;
    const code = text.replace(/\/\/.*$/, '');
    for (const m of code.matchAll(/['"`][^'"`]*?(#[0-9a-f]{3,8})\b/gi)) {
      if (!/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(m[1])) continue;
      report(file, line, `colour literal ${m[1]} — colours live in tokens.css`);
    }
    for (const m of code.matchAll(/(?<![\w.$}])\d*\.?\d+(px|rem|em)\b/g)) report(file, line, `length literal ${m[0]} — sizes live in tokens.css`);
    for (const m of code.matchAll(/\.style\.([a-zA-Z]+)\s*=(?!=)/g)) {
      if (!GEOMETRY_STYLE.includes(m[1])) report(file, line, `style.${m[1]} set from script — only ${GEOMETRY_STYLE.join(', ')} may be set; put the rest in ui/*.css`);
    }
    for (const m of code.matchAll(/\.style\.setProperty\(\s*['"`]([^'"`]+)['"`]/g)) {
      if (!STYLE_SET_PROPERTY.includes(m[1])) report(file, line, `style.setProperty('${m[1]}') — design values belong in ui/*.css`);
    }
    for (const [pattern, what] of MODAL) {
      if (pattern.test(code)) report(file, line, `${what} — the editor has no dialogs; make the action undoable instead`);
    }
  });
}

// Result ----------------------------------------------------------------------

if (problems.length) {
  console.error(`Design lint: ${problems.length} problem${problems.length === 1 ? '' : 's'}\n`);
  for (const p of problems) console.error(`  ${p}`);
  console.error('\nEvery design value comes from extension/ui/tokens.css. See DESIGN.md.');
  process.exit(1);
}

const unused = [...tokens.keys()].filter((name) => !used.has(name));
console.log(`Design lint: OK (${tokens.size} tokens, ${used.size} in use)`);
if (process.argv.includes('--unused') && unused.length) console.log(`Unused: ${unused.join(', ')}`);
