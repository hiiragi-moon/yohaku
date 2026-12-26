---
name: frontend-design-check
description: Use when creating or changing any frontend UI in this project - CSS, markup built in JS, UI copy, icons, spacing, colours, sizes, panel or overlay layout - and before reporting such a change as done.
---

# Frontend design check

Read the rules first, write with tokens only, then look at the rendered result and fix what you see. A change is not done until the screenshots have been looked at.

## Before editing

1. Read `DESIGN.md` at the project root, in full.
2. Read `extension/ui/tokens.css`. These are the only design values that exist.

## While editing

- Every spacing, radius, font size, line height, colour, duration and component size is `var(--yk-…)`. Raw values go in `tokens.css` only.
- Need a value that is missing: check the Fluent 2 ramps in `DESIGN.md` section 2, add a token to `tokens.css`, and update the table in `DESIGN.md`. Never take a value from another design system.
- Follow the ten UI rules in `DESIGN.md` section 5. After the UI works, question each element and delete what is not needed.

## After editing: the loop

Run from the project root.

```bash
npm run lint:tokens
```

```bash
npm test
```

```bash
npm run screenshots
```

1. Fix until lint and tests pass.
2. Open **every** PNG in `screenshots/` with the Read tool. `DESIGN.md` section 7 says what each one shows.
3. Check each against the checklist in `DESIGN.md` section 8: alignment, spacing, hierarchy, mobile (400px and 320px), UI rules.
4. Anything wrong: fix it and go back to step 1. Stop only when a full pass finds nothing.
5. Behaviour changed: add a test in `tests/`. A rule changed: update `DESIGN.md` and `scripts/check-tokens.mjs`.

## Report

State, in this order: lint result, test counts, which screenshots were looked at, what was found and fixed, what was not checked.

## Common mistakes

| Mistake | Instead |
| --- | --- |
| Lint and tests pass, so the screenshots are skipped | Tests do not see overlap, wrapping or misalignment. Look at the images. |
| Looking at one screenshot | A change to the panel shows up in all thirteen states. |
| `padding: 10px` "just this once" | `var(--yk-spacing-m-nudge)`. The lint fails anyway. |
| Adding a hint sentence, a badge or a confirmation dialog | `DESIGN.md` section 5: use a `title`, no badge, make it undoable. |
| Checking Japanese only | Also run `node scripts/screenshots.mjs --locale en-US --out <dir>` when copy or widths change. |

## Using this in another project

Copy this folder and `scripts/check-tokens.mjs`, write that project's `DESIGN.md` (chosen system, ramps, tokens, checklist) and point the three commands at its own lint, tests and screenshot script.
