#!/usr/bin/env node
/*
 * Claude Code PostToolUse hook. After an edit to a UI file, runs the design
 * lint and hands any problems back to Claude (exit code 2) so they are fixed
 * before the work goes on. Configured in .claude/settings.json.
 */
import { spawnSync } from 'node:child_process';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let input = '';
for await (const chunk of process.stdin) input += chunk;
let file = '';
try {
  const payload = JSON.parse(input);
  file = payload.tool_input?.file_path ?? payload.tool_response?.filePath ?? '';
} catch {
  process.exit(0);
}

const path = relative(ROOT, file);
if (!/^extension\/(ui\/.+\.css|content\/.+\.js|background\.js)$/.test(path)) process.exit(0);

const lint = spawnSync(process.execPath, [join(ROOT, 'scripts/check-tokens.mjs')], { encoding: 'utf8' });
if (lint.status === 0) process.exit(0);

process.stderr.write(`${lint.stderr || lint.stdout}\nFix these before going on. Rules: DESIGN.md. After the fix, run the visual check (Skill frontend-design-check).\n`);
process.exit(2);
