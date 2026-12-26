# Agent Instructions

Follow [CLAUDE.md](./CLAUDE.md) for code style, naming, layout, and verification checks.

## UI & Motion

- Every interactive UI surface (popovers, menus, dialogs, drawers, state transitions) must include meaningful, smooth animations consistent with the rest of the app.
- Prefer shared primitives in `src/renderer/src/components/ui/` (`Menu` / `MenuContent` with `popover-motion`, `Modal`, `Tip`, etc.) over hand-rolled un-animated overlays.
