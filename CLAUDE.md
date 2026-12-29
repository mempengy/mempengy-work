# Code style

## Naming

- Name things by what they hold or do: `pendingApprovals`, not `data` or `list`.
- Spell words out: `message`, `response`, `member`, not `msg`, `res`, `m`. This applies to callback parameters too.
- Short names are fine only where they are a convention: `i` and `j` for loop indexes, `e` for an event or a caught error, `_` for an unused value.
- Start booleans with `is`, `has`, `can` or `should`.
- Functions start with a verb. Classes and types are nouns.
- Use these rules for new code and the lines you change. Do not rename unrelated code as part of another task.

## Layout

- Every `if`, `else`, `for` and `while` body is a block with braces.
- Statements end with a semicolon.

## Modularization

- Split code on real seams and responsibilities (distinct state/lifecycle, reuse, or independent testability), not to satisfy a line count.
- Do not create `*-helpers.ts` / `*-utils.ts` dumps or single-caller `part2()` functions just to shrink a file or function.
- Let `complexity`, `max-depth`, and `max-params` drive decomposition. If a linear, low-complexity file or function (e.g., a schema, switch table, or declarative layout) genuinely exceeds the line guardrail, prefer a targeted `// oxlint-disable-next-line` with a brief reason over artificial splitting.

## UI & Motion

- Every interactive surface (popovers, menus, dialogs, panels, status transitions) must have meaningful animations consistent with the design system.
- Reuse the shared primitives in `packages/ui/src/components/ui/` (`Menu`/`MenuContent` with `popover-motion`, `Modal`, `Tip`, etc.) instead of hand-rolled un-animated floating `div`s.

## Checks

Run these before you finish a change:

- `npm run format` (Prettier)
- `npm run lint` (Oxlint). The code already has lint errors and warnings: add no new ones.
- `npm run typecheck`
- `npm test`
