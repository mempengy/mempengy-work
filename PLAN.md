# Pengy: desktop agent workspace (macOS)

Electron app in the spirit of Antigravity / Claude Cowork. Agent harness is deepagentsjs, with an Artifacts-style block editor and a shared browser pane.

## Decisions

- Platform: macOS only (dmg + zip, arm64 + x64, notarized)
- Stack: Electron, Preact (via `preact/compat`), Tailwind v4, shadcn
- Editor: BlockNote (`@blocknote/core` + `@blocknote/shadcn`). Fallback: Tiptap with the same custom blocks if the compat spike fails.
- Agent: `deepagents` (planning todos, filesystem backend, subagents, human-in-the-loop interrupts)
- Providers: several, via `initChatModel("provider:model")` (Anthropic, OpenAI, Google, OpenRouter, Ollama)
- Execution: shell and code, approval-gated
- Browser: embedded, agent-driven

## Architecture

```
Renderer (Preact + Tailwind + shadcn)
  Sidebar | Chat thread | Artifact/Block editor | Browser pane | Chat list | Approvals
        ^ typed IPC (contextBridge, event stream)
Main process (Node)
  AgentService   -> deepagents createDeepAgent()
  Backends       -> workspace-scoped filesystem backend (+ composite routes)
  Checkpointer   -> SQLite (threads, resume, HITL)
  ArtifactStore  -> block docs + version history
  BrowserService-> WebContentsView + CDP
  Secrets        -> Electron safeStorage
  MCP client     -> external tools
```

The agent runs in the main process (or a utilityProcess if it blocks the UI). The renderer never touches Node, the file system, or API keys. It sends intents and receives a typed `AgentEvent` stream (token, tool call, todo update, interrupt, artifact patch).

## Stack

| Area | Choice | Notes |
|---|---|---|
| Build | `electron-vite` + `@preact/preset-vite` | alias `react`, `react-dom` to `preact/compat` |
| UI | shadcn (Radix) | spike dialog, popover, dropdown, command early |
| Styling | Tailwind v4 | shared tokens with shadcn |
| State | `@preact/signals` | suits streaming updates |
| Persistence | `better-sqlite3` + LangGraph SQLite checkpointer | threads survive restarts |

## Block editor (artifacts)

An artifact is a document of typed blocks that the agent and the user both edit.

- Custom blocks (`createReactBlockSpec`): sandboxed HTML/React preview (iframe, strict CSP, no network), Mermaid, chart, table, code, file embed, agent output.
- Agent tools: `artifact_create`, `artifact_read`, `artifact_patch` (insert/update/remove by block id, mapped to `insertBlocks`/`updateBlock`/`removeBlocks`), `artifact_list`.
- Patches carry a base version; the agent re-reads before patching to avoid clobbering user edits.
- Storage: `.pengy/artifacts/<id>/` with `doc.json` and numbered versions (diff and revert).
- Export: Markdown, HTML, PDF.

## Agent harness

- `createDeepAgent({ model, tools, subagents, backend, checkpointer, interruptOn, systemPrompt })`
- Filesystem backend rooted at the workspace with path-escape protection; composite backend routes `/artifacts/` and `/memories/`.
- `write_todos` streams into a live task panel.
- Subagents (researcher, writer, coder, browser) appear as nested collapsible runs and may use cheaper models.
- `interruptOn`: writes outside workspace, shell, code, deletions, network, browser submits. UI shows approve / edit / reject; run resumes from checkpoint.
- Streaming: LangGraph `messages`, `updates`, `custom` modes normalized to one `AgentEvent` union.
- MCP via `@langchain/mcp-adapters`; per-workspace `skills/` folder.
- Per-provider compatibility test suite (tool-call schema strictness, parallel calls); check tool-calling support at model selection.

## Shell and code execution

- `shell_run`: cwd locked to workspace, scrubbed env, timeout, output cap, streamed output.
- `code_run`: Node or Python in `.pengy/runs/`.
- No real sandbox in v1 (`sandbox-exec` is deprecated). Safety comes from approvals: every command asks, with "always allow this exact command/prefix" and a short read-only allowlist.
- Later: container sandbox (Apple `container` or Docker) behind the same tool interface.

## Browser use

Embedded `WebContentsView` beside the chat, shared by the user and the agent.

- Own persistent partition (`persist:pengy-browser`): user signs in once, agent reuses the session. Isolated from the app renderer.
- Driven through `webContents.debugger` (CDP); no Playwright bundle.
- Tools: `browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`, `browser_scroll`, `browser_screenshot`, `browser_extract_text`, `browser_tabs`.
- `browser_snapshot` returns the accessibility tree with stable refs (`ref_12`); click/type target refs. Screenshots only for vision-capable models.
- UI: tabs, address bar, "Agent is controlling this tab" border, instant Stop, user takeover.
- Optional browsing subagent keeps page dumps out of the main context.

Safety (web content is untrusted input):
- Page content is passed to the model labelled as data; system rule that it never carries instructions.
- Approval for form submits, purchases, downloads, and first visit to a new domain (per-thread allowlist).
- The agent never auto-fills credentials; the user signs in themselves.
- The agent cannot read cookies or storage, only rendered pages.
- Block `file://`, `chrome://`, and local-network navigation by default.
- Shell commands proposed right after a browsing step show their source in the approval card.

## Security baseline

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, strict CSP.
- API keys only in `safeStorage`, never sent to the renderer.
- Artifact previews run in an isolated iframe with no access to the app origin.
- All file and shell tool calls resolved against the workspace root and logged.

## Phases

| Phase | Scope |
|---|---|
| 0. Spikes | shadcn and BlockNote on `preact/compat`; deepagents streaming main to renderer; `WebContentsView` + CDP snapshot and click |
| 1. Skeleton | electron-vite, theme, typed IPC, provider and key settings, workspace picker |
| 2. Chat and agent | threads, streaming, tool cards, SQLite checkpointer, multi-provider |
| 3. Planning and approvals | task panel, approval cards, file tree with diffs, `shell_run`, `code_run` |
| 4. Artifacts | BlockNote editor, artifact tools, versioning, live preview |
| 5. Browser | browser pane, CDP tools, takeover/stop, domain approvals |
| 6. Extensibility | subagent view, MCP manager, skills |
| 7. Ship | command palette, auto-update, signing and notarization |

## Spike results

- 2026-12-19: BlockNote 0.58 (`@blocknote/shadcn`) runs on Preact via `preact/compat` (react/react-dom are installed only to satisfy peer deps; the preset aliases them). Verified in the dev renderer: editor mounts, slash menu works, a custom `priceChart` block renders, and agent-style `insertBlocks` patches land while the user is editing. Notes: pass `className`, not `class`, to `BlockNoteView`; add `@source` for the package in Tailwind v4; define the shadcn tokens (`--popover`, `--secondary`, etc.). Not yet verified: drag handles, side menu and formatting toolbar, Electron packaged build.

- 2026-12-19 (deepagents): `createDeepAgent` in Electron main with a scripted model streams tokens, todos (needs `todoListMiddleware`; not built in), and tool calls. `interruptOn` pauses `execute`/`write_file`/`edit_file`, and resume via `Command({resume:{decisions}})` runs the command. `LocalShellBackend` (virtualMode, scrubbed env) provides the shell. Run: `npx tsx scripts/spike-agent.ts`. Untested: real providers, reject/edit decisions, path escape, subagent events.
- 2026-12-19 (browser): `WebContentsView` + `webContents.debugger` (CDP) passes 12 headless checks: navigate, AX-tree snapshot with refs (hidden text excluded), type, click, link navigation, stale-ref rejection, screenshot, and blocking of file://, chrome://, localhost and private IPs. Gotcha: input events are dropped unless `Emulation.setFocusEmulationEnabled` is on (or the window is visible). Run: `PENGY_SPIKE=browser npx electron .` after `electron-vite build`. Untested: native view overlay alignment in the real window, popups, downloads, iframes/shadow DOM in snapshots, CAPTCHA/login flows.

- 2026-12-19 (overlay): `PENGY_SPIKE=overlay npx electron .` (after build) checks the native view against the renderer slot across tab switch, pane collapse/reopen and window resize; all match. Two bugs found and fixed: the sandboxed preload must be CommonJS (ESM preload silently left `window.pengy` undefined, so no IPC worked), and slot position changes during pane animations need per-frame polling (ResizeObserver misses them). Known limitation: the native view paints above all HTML, so renderer popovers/tooltips that overlap the browser area are hidden behind it. Not verified by eye (no screenshot).

- 2026-12-19 (Phase 1): keys in `safeStorage` (secrets.json, 0600, never sent to the renderer), settings.json, workspace picker with recents, threads/transcripts in SQLite via built-in `node:sqlite` (works in Electron 45, no native rebuild), and one typed contract in `src/shared/ipc.ts` (a missing handler is a compile error). Tests: `npx tsx scripts/test-phase1.ts` (19 checks) and `PENGY_SPIKE=ipc npx electron .` (real renderer to main round trip, isolated profile). Not yet exercised: a real key saved through the macOS Keychain, a real model run, the native folder dialog.

## Risks

- BlockNote/shadcn on Preact compat may break. Decide in Phase 0; fall back to Tiptap and hand-picked shadcn components.
- Prompt injection via the browser, combined with shell access, is the largest security risk. Mitigated by approvals, data-labelled page content, and source shown in approval cards.
- deepagents moves fast: pin versions, keep it behind one `AgentService` interface. (Checked 2026-12-19: `deepagents` 1.17.3, peers on `langchain`, `@langchain/core`, `@langchain/anthropic`, `@langchain/openai`, `@langchain/langgraph`.)
- Long runs can block the main process: move to `utilityProcess` if needed.
- Concurrent human/agent edits to a block: block-level patches with version checks.

## Phase 2 results (real chat)
- Chat renders from the live transcript store (user/text/tool/plan/approval/error blocks); approve, reject and edit all work against the fake agent in the preview; history reloads per thread; the old mock store is gone.
- Approvals survive restart: `DatabaseSaver` persists LangGraph checkpoints (`scripts/test-resume.ts`).
- Checks: `test-phase1` 19/19, `test-transcript` 13/13, `test-resume` pass, `PENGY_SPIKE=ipc` bridge OK, `tsc --noEmit` clean.

## Providers and models (current design)
No models exist until a provider is connected, and the user never curates the list: models can be neither added nor deleted by hand. Settings > Providers: Anthropic, OpenAI, Google, OpenRouter, OpenCode Go, OpenCode Zen (each: paste an API key, press Connect), Ollama (URL, press Connect) and any number of **custom providers** (name + OpenAI-compatible base URL + key, via "Add provider…").
- **Connect** = ask the provider for its model list with that key (`src/main/agent/providers.ts`); a 401/403 means the key is rejected and nothing is saved. On success the key goes to the Keychain and the provider's models become the picker entries. If the list cannot be loaded (offline), the key is still saved and Pengy says it will retry next launch.
- **Every load refreshes** every connected provider's list (`refreshStoredModels`, called from `src/main/index.ts`): success with a non-empty reply replaces the stored list; an unreachable provider or an empty reply keeps the old one, silently. Ollama refreshes too, while it has models.
- **Custom providers** (`custom-<uid>`, stored in `customProviders`): OpenAI-compatible endpoints listed through `GET {baseUrl}/models` with the key as bearer. Their models survive only while the provider exists and has a key (`Settings.normalize`). Removing a custom provider drops it, its key and its models. Custom ids avoid colons so "provider:model" keeps splitting.
- **Disconnect** removes the key and that provider's models; the active model moves to another connected model or becomes empty. A model of an unconnected provider can never be added or selected (`Settings.normalize`). The renderer cannot change the list at all (`settings:update` no longer takes `models`).
- **OpenCode Go / Zen** are OpenAI-compatible gateways (`https://opencode.ai/inference/go/openai/v1`, `.../inference/openai/v1`): `GET /models` lists what the key can use; requests need an `x-opencode-session: ses_…` header (fresh id per model instance). No OpenCode server, database or config file is read anywhere any more.
- Limitation: gateway and custom-provider models that need Anthropic/Google wire formats are called through the OpenAI-compatible route and may fail; unverified.
- Checks: `test-providers` 57/57 (mocked per-provider listing, variants, custom providers, startup refresh rules, gateway and custom model config), `test-phase1`, `test-resume` pass; `tsc` clean. Earlier, with the user's own key: `GET /models` returned 38 (Go) and 137 (Zen) models, and a deepagents prompt through opencode-go returned "pong".
- Not verified: the Electron window; a real custom provider; real Anthropic/OpenAI/Google/OpenRouter/Ollama listing (mocked only).

## Model variants
- Models can offer variants (selectable reasoning effort: `low/medium/high/xhigh/max/minimal/none`). Variants are opaque ids on `ModelEntry.variants`; where they come from (listing) and how they change the request (`applyVariant` in `src/main/agent/models.ts`) are per-provider tables — the OpenCode gateways and custom OpenAI-compatible endpoints report `capabilities.reasoning.effort`, so those are implemented and the rest follow later with one check each.
- The chosen variant is stored per model (`activeVariants`, like context window overrides) and sent as `reasoning_effort` on OpenAI-compatible routes; empty = provider default. Changing it rebuilds the agent (variant in the cache key).
- UI: the model dropdown shows a "Variant" submenu on the selected model only (Default + offered levels); the trigger reads `glm-5.3 · high`. Tests: `scripts/test-providers.ts` (40 checks, includes variant parsing, persistence rules and kwarg pass-through).

## Files tab (real) and streaming polish
- Streaming: words fade in (`useReveal` + `.tok`), no typewriter; sending eases the chat to the bottom (`useStickToBottom`).
- Gateways: message `name` fields are stripped (`stripMessageNames`) so Claude models work on OpenCode Go.
- Files tab: `files:tree` (workspace, capped 500 nodes, skips .git/node_modules) and `files:changes(threadId)`. `ChangeTracker` snapshots a file on `write_file`/`edit_file` tool_start (before approval), so the diff is first-seen vs now. Shell-made changes show in the tree but not as diffs. Tests: `scripts/test-files.ts`.

## Artifacts (Phase 4, first cut)
- One markdown document per thread in SQLite (`artifacts`, `artifact_versions`, cap 50). Agent tools: `artifact_create` (create/replace), `artifact_read`, `artifact_edit` (exact single-match replace). No approval needed.
- The editor loads markdown into BlockNote (`tryParseMarkdownToBlocks`), saves edits back as markdown after 600 ms (no new version), reloads when an `artifact_*` tool ends or a run ends. History button lists earlier versions; restoring is itself a new version.
- Known limits: custom blocks (priceChart) don't survive the markdown round trip; the user's edit and an agent write at the same moment: the agent write wins. Tests: `scripts/test-artifacts.ts`; real model run via `PENGY_SPIKE=e2e PENGY_E2E_PROMPT=...`.

## Document comments
- Threads anchored by quoted text (not position), so they survive edits and the markdown round trip. Table `comments` (root + flat replies, `resolved` on the root). Select text, then Comment or Ask Pengy (sends "address my comment #id"). Open threads are highlighted with the CSS Custom Highlight API; the Comments panel (header button, count badge) lists, replies, resolves, deletes, jumps to the passage. A quote that no longer appears is shown struck through.
- Agent tools: `artifact_comments`, `artifact_comment_reply`, `artifact_comment_resolve`, `artifact_comment_add`. Tests: `scripts/test-comments.ts`; real model run verified.
- Limits: a quote repeated in the text highlights its first occurrence; quotes spanning bold/links match per line only if the plain text is identical.

## Several documents per chat
- `artifacts` now has its own `id` per document (migrated from one-per-chat on first launch; versions and comments carried over; backup was taken before the first migration). `artifact_create` with a new title adds a document, an existing title (any case) replaces it. With more than one document the agent must pass `artifact_id` (reads and writes), so a change never lands on the wrong one; `artifact_list` lists them. Tool failures are returned to the model as text instead of aborting the run.
- UI: chips above the editor when a chat has 2+ documents; the one the agent created or changed becomes the one shown (and the pane opens); each document has its own history, comments and download.
- No UI to delete a document yet.

## Right pane tabs (step 1)
- One tab strip: document tabs (one per open document), Browser, Files. Documents exist whether or not open; closing a tab never deletes anything. `+` lists all documents (open ones ticked), Browser, Files and Recently closed (max 10 kept, 5 shown). Close with the x or middle-click; Shift+Cmd+T reopens the last closed tab. Layout (open tabs, order, active, closed list) is saved per chat in localStorage (`pengy.tabs.<task>`).
- Auto-open rules (`src/renderer/src/docs.ts`): a document the agent creates or changes opens and takes focus (even one you closed, since it just changed); opening a chat with no saved layout shows its newest document; the first agent browser call opens the Browser tab. Pure transitions are in `tabs.ts`, tested by `scripts/test-tabs.ts`.
- Step 2 (built): several browser tabs per chat. `BrowserManager` (src/main/browser/manager.ts) owns one native view per tab, max 8 per chat, and a tab can only be used by its own chat. Browser tools take an optional `tab` id (default: the tab used last) and add `browser_open_tab`, `browser_list_tabs`, `browser_close_tab`; errors go back to the model as text. Main pushes `browser:event` (opened/state/closed) so the pane shows tabs the agent opens, with a live title and address. Each tab has its own address bar and back/forward/reload. Closing a tab destroys its page; reopening restores the URL only, and the page is created when the tab is shown. Checks: `PENGY_SPIKE=browser-tabs`. Not built: a per-tab Take over / Stop control and a pulsing dot while the agent uses a tab (the Take over button is still a mock).

## Tool history, stop, browser visibility
- **Tool groups:** two or more consecutive tool calls fold into one row (`src/renderer/src/groups.ts`, `ToolGroup` in Chat.tsx). Live: the current call with a spinner, open. Done: counts by kind ("Ran 2 commands · Changed 1 file · 1 failed"), collapsed. Text, plans, approvals and `artifact_*` calls end a group; a single call stays a plain row. Rendering only, so old threads regroup.
- **Stop:** the composer button also shows at an approval prompt (it rejects the pending calls, then aborts). Esc stops from anywhere unless a menu or dialog is open. A stopped run shows a "Stopped" note.
- **Browser visibility:** tabs work in the background by default (they join the strip without focus or opening the pane). `browser_show` focuses a tab and opens the pane, `browser_hide` sends it back, `browser_open_tab` takes `show`. The system prompt says to show a tab only when the user needs to see or act on it. Checks: `PENGY_SPIKE=browser-tabs`, `scripts/test-groups.ts`.
- **Tab reuse:** `browser_open_tab` reuses a blank tab or one already on the same page; the prompt and tool descriptions tell the agent to use `browser_navigate` in its current tab and open a new tab only for side-by-side pages.

## Outline-first documents
- `artifact_create` takes an `outline` (headings with a one-line intent); every section starts as `[[pending: intent]]`. `artifact_section(heading, markdown)` fills one pending section and refuses anything already written, so it never overwrites the user's text. Helpers and tests: `src/shared/outline.ts`, `scripts/test-outline.ts`. The prompt tells the agent to outline first for documents of more than two sections and mirror them in its plan.
- Editor: new markdown is applied as a block diff (only changed blocks are replaced) so cursor and scroll stay put; new blocks fade in; the view follows the writing until the user scrolls. Pending markers are covered by a read-only overlay placeholder; a pill shows "Writing · N sections left"; the document tab pulses while sections are pending and the run is live.
- Do not write attributes into the ProseMirror DOM from a MutationObserver: ProseMirror rebuilds the node and the two loop forever (it froze the renderer). The overlay only reads.
- Loads are ordered with a sequence number so an older parse never lands after a newer one; what the editor holds after applying counts as saved, so applying never saves back over a newer agent write.
- **Streaming a section:** the model's tool-call argument chunks for `artifact_section` are parsed as they arrive (`src/shared/partial.ts`) and forwarded at most every 120 ms as `artifact_draft` events (not persisted). The editor lays the text so far over the stored markdown with `fillSection` and applies it as a block diff; it counts as saved, so a draft is never written to the store. The finished tool call replaces it. `artifact_create` itself is not streamed.
- **Fade in the editor:** new words fade with the chat's `tok-in` (0.5 s opacity), applied as ProseMirror inline decorations on only the words that were not already there (`fadeWords` in ArtifactEditor.tsx). A streamed draft shows whole words only. Text that streamed in is not animated again when the section completes (only the few trailing words are); tables and code, which cannot fade word by word, use the block fade only when they arrive without streaming.
- **Tool lines:** plain-language labels (`WORDS` in Chat.tsx: 'Ran a command', 'Opened example.com', 'Wrote “Pricing”'); the command, arguments and output show only when a line is expanded. Approval cards still show the full command, since you are approving it.
- **Quote:** selecting text in the chat or a document shows a Quote button (documents: next to Comment). Quotes collect as chips above the composer and go out as markdown blockquotes ahead of the question, with the document title as the source (`src/shared/quotes.ts`). Sent messages show them as quote blocks; thread titles skip them.

## Compaction
- deepagents summarizes by default, but at 170k tokens (or 85% of a window the model reports). Gateway and local models report nothing, so Pengy replaces the built-in middleware with its own limits (`src/main/agent/context.ts`): window by model family (override in Settings, floor 16k), compact at 75%, keep the latest 10%, trim old tool arguments from 60%.
- Summarized history and oversized tool results go to `<userData>/spill`, via a CompositeBackend, never into the user's workspace.
- Browser tool results are clipped at 24k characters.
- UI: a context meter in the composer from 50% (click it, or type `/compact`, to summarize before the next message), a "Earlier messages summarized" divider in the transcript, a Context window row in Settings. `usage` events are not persisted; `compacted` is.
- Checked with a real model at an 8k window: six compactions during one long task, the secret word survived, no files appeared in the workspace.

## Permission modes
- Per chat (`threads.permission`): `ask` (default), `edits`, `auto`. The picker in the composer sets the open chat's mode; on the new-chat page it sets the default (`permissionMode` in settings) that new chats copy when they are created. Chats from before this existed have no value and follow the default. Forks and side chats copy the source chat's mode, and a worker starts with its parent's. Applies from the next message. File tools stay confined to the workspace in every mode.
- One policy decides everything: `src/shared/policy.ts` holds a table of every tool (its effect and the chat types that get it), a matrix of effect × permission mode, and plan-mode overrides. `decide(tool, chat, context)` returns allow, ask or deny. The approval middleware (`interruptFor` in `agent/permissions.ts`), the plan guard, the tool list per chat type and the read-only sub-agent tools are all derived from it. A tool with no entry counts as external and asks. `tests/shared/policy.test.ts` snapshots the matrix and fails when a registered tool has no entry. The picker's summary is generated from the same table.
- Hard limits stay where they are enforced, in every mode: workspace confinement and the `.git` block in the file backend, and the OS sandbox.
- Matrix (✅ runs, ❓ asks): read, in-app content, web reads ✅ everywhere. Editing files: ask ❓, edits ✅ (❓ for config, CI and secret files), auto ✅. Saving Word/Excel files: ask ❓, else ✅. Commands: ask ❓ unless on the project allowlist; edits ✅ unless network, unsandboxed or sandbox off; auto ✅. Browser clicks and typing, git changes and workers, memory, MCP tools: ask and edits ❓, auto ✅. Plan mode refuses edits, saves, git changes, browser actions, stopping tasks and any command that is not read-only or is unsandboxed, and MCP tools ask even in auto. A call plan mode refuses shows no approval card.

## Attachments
- Attach with the paperclip, by dropping files anywhere in the window, or by pasting (screenshots). Up to 6 per message.
- Images (png, jpg, gif, webp, up to 8 MB) go to the model as pictures; text files (up to 200 KB, no binary bytes) are inlined as `<attached_file name="…">`. Anything else is refused with a plain message (PDF and Office files are not supported yet).
- Files live in `<userData>/attachments` (bytes plus a small metadata file), never in the workspace. A message may only reference ids the store made. The user item keeps the metadata, so sent messages show thumbnails and chips after a restart.
- CSP allows `blob:` images for the preview chips. Checked with a real model: a text file's contents and a red square were both read correctly.
- Not done: deleting a thread does not delete its attachment files.

## Asking the user
- `ask_user` tool (`src/main/agent/tools/ask-tools.ts`): 1–4 questions, each with a short header, 2–4 options (label + description), `multiSelect`. It calls LangGraph `interrupt()`, so the run pauses at the question and the same call returns the answers when the run resumes (`agent:answer`, `AgentService.answer`). Works with permission modes (it is not an approval) and survives an app restart (the interrupt lives in the checkpoint).
- Events `ask` and `answered` are persisted. The reducer shows an `ask` block instead of a tool row; the composer is blocked and the chip reads "Waiting for you". Stop answers "skipped" first, then stops.
- UI: a card with radio or checkbox options and an "Or write your own answer…" field per question; it collapses to "You answered / Audience: …" afterwards. Skip returns a note telling the agent to use its judgment.
- System prompt asks for one call with all questions, only when a choice changes the work.
- Open questions: a question with no options shows a text box (optional `placeholder`) and is answered by typing. One option alone is refused (2–4, or none).
- Layout: the live question floats above the composer as a stepper (Back / Next, "2 of 3", progress dots; Enter advances); choices stack in a single column. The transcript keeps only the "You answered" summary.
- Not done: a question raised inside a sub-agent is untested.

## Conversation titles
- A new thread is named from its first message at once (`provisionalTitle`, 48 chars). When the first reply finishes, the thread's own model writes a 3–6 word title (`AgentService.title`, 20 s timeout, cleaned by `cleanTitle`), and the sidebar and header refresh through a `title` event (not saved).
- A generated title is applied only while the thread still has its provisional title (`threads.title_source`, checked by `ThreadStore.canRetitle`), so a title the user chose is never overwritten. One attempt per thread per session; if the first run stops at an approval or question, the next message tries again. Failures leave the provisional title.
- Uses the active model, so it costs one short call per thread. A cheaper "small model" setting is a possible later addition.

## Thinking and summaries
- The model's reasoning streams as `thought` events (`additional_kwargs.reasoning_content`, or `thinking`/`reasoning` content blocks), coalesced and saved like text. The chat shows a collapsible "Thinking" block that is folded by default (the shimmering label shows it is working) and becomes "Thought for Ns" when the answer starts; the user opens it to read. Its words fade in at a steady pace like the chat (`FadeText`, built on `useReveal`). Sub-agent reasoning is not shown.
- Compaction streams too: the summarizer calls the model with a `nostream` tag, so `streamSummaries` wraps the model to stream that call under the `pengy-summary` tag. The service turns those chunks into `summary_token` events (not saved) and the chat shows "Summarizing our conversation" with the text as it is written. The `compacted` event carries the final summary, so the divider can be expanded later, after a restart too. This also covers automatic compaction.
- Opening a chat shows everything already there at once (`Calm` context: blocks up to the seq present at open); only blocks that arrive afterwards fade in. The list is keyed by thread so nothing is reused between chats. The header title fades only when it changes within the same chat.

## Plan card when a run ends
- Only the latest plan of a running (or approval-paused) chat is live: spinner, shimmering bar. Otherwise nothing animates. If the run was stopped or failed and the plan is unfinished, the card shows a "Stopped" badge, a grey bar and a static marker on the item that was in progress; older plans are simply frozen.
