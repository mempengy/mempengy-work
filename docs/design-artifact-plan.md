# Design artifacts with OpenPencil: assessment and plan

Status: proposal. Nothing is built.

## Assessment

Feasible. The engine and agent tools fit this app well. The visual editor is the hard part.

[OpenPencil](https://openpencil.dev/) ([source](https://github.com/open-pencil/open-pencil), MIT) is a Figma-like editor. It reads and writes `.fig`. The published version is 0.18.0, and its release notes include breaking changes, so pin exact versions.

### What fits

- `@open-pencil/core` needs no browser and no Vue. It has the scene graph, layout, `.fig` read and write, and PNG, SVG, PDF and JSX export. Its command line tool renders headlessly in Node.
- `@open-pencil/core/tools` exports `ALL_TOOLS`. Each has a name, description, Valibot input schema and `execute(figma, args)`. We can wrap them as LangChain tools without running OpenPencil's MCP server, which needs the OpenPencil app running.
- A design is one binary file, so it can be stored like an Office file (`artifacts.bytes`, with a text rendering in `markdown`).

### What does not fit

- **No drop-in editor component.** `@open-pencil/vue` is a headless Vue 3 kit. The full editor exists only inside their app.
- **Their embed protocol refuses our window.** `@open-pencil/embed` accepts only an `http` or `https` parent. Our packaged renderer loads from `file://` (`src/main/window.ts:54`).
- **The embed protocol only opens and saves whole files.** It cannot apply one agent change to an open document, so selection, zoom and undo may reset after an agent edit (unverified).
- **WebAssembly is blocked** by our renderer's content security policy (`src/renderer/index.html`). Rendering in the renderer would need it loosened, or a separate frame with its own policy.
- **Network by default.** Missing fonts come from Google Fonts and Fontsource, and icons from the Iconify API. A self-built app sends no telemetry ([privacy page](https://openpencil.dev/overview/privacy)).

### Overlap with what we have

Canvas (`html_create`) and a2ui already cover mockups. Without clear routing, agents will pick among three tools badly. Proposed rule:

| The user wants | Kind |
|---|---|
| A visual to hand-edit in layers, or a `.fig` file, poster, screen design or icon set | Design |
| A clickable prototype with JavaScript | Canvas |
| A small panel in the app's own style | a2ui |

## Editor options

| | How | Gains | Costs |
|---|---|---|---|
| A. Embed their app (recommended) | Build their web app from the pinned tag, ship the static files, show it in a frame with our own small bridge | Full editor | A second build (they use Bun), a patch to carry, their look, parts to hide (AI chat, collaboration, Cloud) |
| B. Our own editor on `@open-pencil/vue` | A Vue island inside the Preact app | Our look, live agent edits | We write the whole editor UI, and the app gains a second UI framework |
| C. Preview only | Main renders PNG, the pane shows it | Small and safe | No hand editing |

Recommendation: ship C first as a milestone, then add A. Choose B only if option A fails its spike or live co-editing matters more than effort.

## Design

- **Kind:** `design`. `bytes` holds the `.fig`; `markdown` holds a layer outline with the text content, for search.
- **Engine:** in the main process. Move it to a utility process only if rendering stalls the UI.
- **Editing rule:** as for flow artifacts today. An agent write makes a version. If the user has unsaved edits when the agent writes, ask; never overwrite silently. The agent flushes the open editor before it reads.
- **Agent tools:** a few, not the whole registry, because every tool definition is sent with every model call.
  - `design_create`: a new design from Design JSX
  - `design_read`: layer tree, one node's details, or a screenshot for models that see images
  - `design_render`: add or replace a part with JSX
  - `design_change`: a batch of registry operations (`set_fill`, `set_text`, `update_node` and so on)
  - `design_help`: the schema of an operation or the JSX reference, fetched when needed
  - `design_export`: PNG, SVG, PDF, `.fig` or JSX
- Leave out registry tools that reach the network or run code (`eval`, web search, stock photos, image generation).
- **Network:** allow font and icon downloads in main. Block all network in the editor frame, as `serveFrames` does for shown pages.

## Phases

### 0. Spikes (decides the rest)

1. In Electron main: create a document, render JSX into it, save `.fig`, reload it, export PNG. Check text with system fonts and no network. The font code in their command line tool is not published, so we may need our own.
2. Check that the packaged app finds `canvaskit.wasm`, and measure the size added. Unpacked on npm: core 21 MB, canvaskit 10 MB.
3. Build their web app at v0.18.0 without Tauri and Cloud. Load it in a frame under a custom scheme, open a `.fig`, edit, get the bytes back. Check what reloading does to selection and zoom.

Stop and report if 1 fails. If 3 fails, decide between B and staying with C.

### 1. Artifact kind and preview

- `src/shared/ipc/artifacts.ts`, `src/main/artifact-rows.ts`: add `design` to `ArtifactKind` and `toKind`.
- `src/main/artifacts.ts`, `src/main/artifact-reads.ts`: every `kind === 'office'` check that means "binary file" must cover design too (create, write, save, restore, version limit, `getBytes`).
- `src/shared/inline-artifact-links.ts` and `[[design:<id>|title]]` markers, including the pattern in `src/main/transfer/import-rows.ts`.
- Renderer: `tabs.ts`, `TabBody.tsx`, `TabChip.tsx`, `PaneActions.tsx`, `ArtifactsTab.tsx`, `ArtifactLink.tsx`, `doc-artifact-links.tsx`, a `DesignView` with pages, zoom and history, and names in the theme copy.
- Export menu: PNG, SVG, PDF, `.fig`.

### 2. Agent tools

- `src/main/agent/tools/design-tools.ts`, plus entries in `src/shared/policy.ts`.
- A `design` group in `src/main/agent/tool-groups.ts`, hidden in code chats, with the routing rule above. Update the `visuals` guide and the `html_create` description to match.
- `THIRD-PARTY-NOTICES.md`: add OpenPencil and CanvasKit.

### 3. Editor (option A)

- A script that builds the editor from the pinned tag, with our patch and bridge, into the app's resources.
- Its own scheme and content security policy, no network.
- Save, unsaved-edit handling, and reload after an agent write.

### 4. Later

Import `.fig`, `.sketch` and `.pen` files from the workspace, "New design" in the pane menu, comments on layers, live agent edits in the open editor.

## Tests

- Unit tests for the store: create, write, restore, copy to another chat, export and import of a data archive.
- Engine round trip: JSX to `.fig` to outline.
- Tool tests for stale `base_version` and unknown operation names.
- A check in the built app for the WebAssembly path and the editor frame.
- `npm run format`, `lint`, `typecheck`, `test`.

## Open decisions

1. **Editor:** A (recommended), B or C.
2. **Network:** allow font and icon downloads (recommended), or bundled and system fonts only.
3. **Scope of first release:** phases 1 and 2 (recommended), or wait for the editor.

## Not verified

No OpenPencil package was installed or run. The findings come from its docs, its source at v0.18.0 and npm metadata. In particular: headless use through the published packages, the constructor for the `figma` object the tools need, building their web app without Tauri, and reload behavior in the editor.
