# @mempengy/ui

The React 19 window (with `@preact/signals-react` automatic `.value` tracking via `tools/build/renderer.ts`).

See [ARCHITECTURE.md](../../ARCHITECTURE.md), "Repository layout", for what this package may import.

## Directory map

| Path | Responsibility |
| --- | --- |
| `src/state/` | App, library, place, provider, and settings signals (`state/index.ts` barrel) |
| `src/*.ts` | Live session/workspace controllers (`agent.ts`, `layout.ts`, `tabs.ts`, `docs.ts`, `jobs.ts`, `history.ts`, `attachments.ts`, `tool-drafts.ts`) |
| `src/components/ui/` | Shared Radix/CVA design-system primitives (`Button`, `Modal`, `Menu`, `Popover`, `Tip`, `Input`, `Tabs`, etc.) with standard motion |
| `src/components/` | Feature-agnostic app surfaces (`Chat.tsx`, `PaneWorkspace.tsx`, `RightPane.tsx`, `SettingsDialog.tsx`, `ArtifactEditor.tsx`, `sidebar/`, `rightpane/`, `chat/`) |
| `src/contrib-host/` | Renderer feature registry (`registry.ts`), artifact type registry, and feature client bridge |
| `src/chat-slots.tsx` | Extension slots filled by features that participate in the chat stream |

## Cloud footer & profiles

The cloud footer uses the same account menu on Desktop and web, showing the signed-in user's display name, initials and connection status. Its subtitle prefers the account email, then the mapped username, then the user ID; the menu shows the server. Desktop keeps the local footer when a local workspace is selected. First-run setup suggests the cloud display name when the profile has no saved name; the person can edit it. Desktop keeps a separate profile for each connected cloud.
