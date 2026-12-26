/*
 * Renders the toolbar icons (16, 32, 48, 128px) from one SVG.
 * Colours are read from the design tokens, so the icon follows the palette.
 *
 *   npm run icons
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const tokens = readFileSync(join(ROOT, 'extension/ui/tokens.css'), 'utf8');
const token = (name) => new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(tokens)[1];

const colors = {
  surface: token('--yk-color-surface'),
  margin: token('--yk-color-margin'),
  padding: token('--yk-color-padding'),
};

/** A dashed margin frame around a solid padding square. Small sizes drop the dashes. */
function svg(size) {
  const dashed = size >= 48;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 128 128">
    <rect width="128" height="128" rx="28" fill="${colors.surface}"/>
    <rect x="24" y="24" width="80" height="80" rx="10" fill="none" stroke="${colors.margin}"
      stroke-width="${dashed ? 8 : 12}" ${dashed ? 'stroke-dasharray="15 9.4" stroke-dashoffset="7.5"' : ''}/>
    <rect x="48" y="48" width="32" height="32" rx="5" fill="${colors.padding}"/>
  </svg>`;
}

const outDir = join(ROOT, 'extension/icons');
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const size of [16, 32, 48, 128]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block}</style>${svg(size)}`);
  await page.screenshot({ path: join(outDir, `icon${size}.png`), omitBackground: true });
  console.log(`icon${size}.png`);
}
await browser.close();
