<div align="center">

<img src="packages/themes/src/pengy-default/assets/icon.png" alt="Mempengy Work penguin logo" width="128">

# Mempengy Work

**A desktop AI agent for your documents and your code, with your own model keys.**

[Website](https://work.mempengy.com) · [Install](#install) · [Features](#what-it-does) · [Development](#development) · [Contributing](#adding-a-feature)

[![License: MIT](https://img.shields.io/badge/license-MIT-22c55e)](LICENSE)
![Platform: macOS](https://img.shields.io/badge/platform-macOS-1d1a17?logo=apple&logoColor=white)
![Status: early development](https://img.shields.io/badge/status-early%20development-f59e0b)
![Built with Electron](https://img.shields.io/badge/built%20with-Electron-47848f?logo=electron&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178c6?logo=typescript&logoColor=white)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/document-dark.png">
  <img src="docs/images/document-light.png" alt="A chat on the left and the pricing brief the agent wrote on the right" width="100%">
</picture>

</div>

Mempengy Work runs on your Mac. The agent reads and edits the files in a folder you choose, browses the web in a tab you can watch, and asks before it does things that need your approval.

> [!NOTE]
> Mempengy Work is in early development. Expect bugs and breaking changes.

## What it does

Each chat works in one of two modes.

### 📝 Work: documents and research

- Write documents with the agent in a block editor, with version history and comments
- Create and edit Word, Excel and PowerPoint files
- Browse and search the web in tabs inside the app
- Show charts, diagrams and other visuals

<img src="docs/images/slides-light.png" alt="A slide deck the agent built, open in the slide editor beside the chat" width="100%">

### 💻 Code: software projects

- Run commands in a sandbox
- Search code with `ripgrep` and `ast-grep`, and query language servers
- Review the agent's changes and work with git
- Hand tasks to background workers

<img src="docs/images/code-dark.png" alt="A coding chat where the agent changes the auth middleware and runs the tests" width="100%">

### 🐧 Huddle: a team of experts (experimental)

Several expert agents work on one request. They question each other while you steer.

<img src="docs/images/huddle-light.png" alt="A Critic and a CFO penguin discussing a launch plan, then Pengy summing up" width="100%">

### 🧰 In both modes

- **Skills, plugins and MCP servers** to add tools and know-how
- **Permission modes** per chat: ask first, auto-approve edits, or auto-approve everything
- **Plan mode**, so you can review an approach before anything changes

## Model providers

Bring your own API key. Connect any of these in **Settings → Providers**:

- Anthropic
- OpenAI
- Google
- OpenRouter
- OpenCode Zen and OpenCode Go
- Ollama, for local models
- Any OpenAI-compatible endpoint

The app has no models until you connect a provider. Your provider bills you for what you use.

## Install

<!-- TODO: confirm once the first release is published -->

Download the latest `.dmg` from [Releases](https://github.com/mempengy/mempengy-work/releases). Choose `arm64` for Apple silicon or `x64` for Intel. Until the first release is out, [run it from source](#development).

Mempengy Work supports macOS. The build config has Windows and Linux targets, but they are not tested or released.

### Open a folder from the terminal

In the installed app, choose **Install command** under **Settings → Advanced → Command line**. Then, in a terminal:

```bash
mempengy            # the current folder
mempengy ~/code/app # another folder
```

The folder opens in Code mode, in a new chat. You can also drop a folder onto the Dock icon.

### Start over or uninstall

To start as a new install, choose **Reset app** in the data settings. It deletes your chats, settings, API keys, memory, skills, plugins and the files in the app's workspaces. Folders you linked are not touched.

Moving the app to the Trash does not delete its data. To remove that too, quit the app and delete these folders:

- `~/Library/Application Support/com.mempengy.work`
- `~/Library/Caches/com.mempengy.work`

## Run it for a team

Mempengy can also run as a server that several people sign in to, with a computer for each person that runs their commands (on the same host, in Docker, or in Kubernetes). Start with [docs/self-hosting.md](docs/self-hosting.md), then [docs/provisioning-guide.md](docs/provisioning-guide.md). On Kubernetes, install with the Helm chart: [docs/helm-guide.md](docs/helm-guide.md). The index of all design notes is [docs/README.md](docs/README.md).

## Privacy and safety

- API keys are encrypted with Electron's `safeStorage` and are not sent to the app's window.
- Chats and settings are stored on your computer.
- What you send to the agent, including file contents it reads, goes to the model provider you choose. Web searches go to your search provider.
- Sandboxed commands cannot read common credential locations such as `~/.ssh` and `~/.aws`.

An AI agent can make mistakes, and web pages or files it reads can try to mislead it. Check what you approve, and be careful with the auto-approve mode.

## Development

You need macOS and Node.js 26.

```sh
git clone https://github.com/mempengy/mempengy-work.git
cd mempengy-work
npm install
npm run dev
```

| Command | What it does |
|---|---|
| `npm run typecheck` | Check types |
| `npm test` | Run unit and integration tests |
| `npm run lint` | Lint with Oxlint |
| `npm run format` | Format with Prettier |
| `npm run build` | Build main, preload and renderer into `out/` |
| `npm run bench` | Measure streaming, opening a chat and memory (see [`tools/bench/`](tools/bench/README.md)) |

The app is built with Electron, Vite, React, Tailwind CSS, LangGraph and [Deep Agents](https://github.com/langchain-ai/deepagentsjs).

```
packages/core/src/        Engine: agent, tools, sandbox, storage, container control & runtime
packages/ui/src/          The window components and state (React)
packages/shared/src/      Pure types, logic, IPC contracts and feature manifests
packages/themes/src/      Branding, colors and interface text
packages/feature-api/src/ The facade features import from core and ui
packages/features/src/    Features: browser, computer use, Office, flow, a2ui, html, huddle, worker, git, lsp, code-review
packages/hub-sdk/src/     Contracts for admin-pluggable authenticators, provisioners and model authorizers
apps/desktop/             Electron main process and preload bridge
apps/server/              Headless HTTP control plane and container entrypoint
apps/web/                 Web & Electron renderer entrypoint
apps/cli/                 The `mempengy` CLI
modules/                  Bundled auth, provisioner and model-authorizer modules (`@mempengy/*`)
tests/                    Tests
tools/bench/              Performance benchmarks
tools/evals/              Agent evaluations against real models
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for how the code fits together and [CONTRIBUTING.md](CONTRIBUTING.md) for how to work in it.

### Adding a feature

Everything beyond the plain chat is a feature in [`packages/features/`](packages/features/README.md): the browser, computer use, Office files, diagrams, git and the huddle. A feature can add agent tools, tabs, settings pages, kinds of artifact, chat cards and model providers without changing `packages/core/`. [Write your first feature](docs/write-your-first-feature.md) is a step-by-step guide, and `packages/features/README.md` is the reference.

### File names

- A file named after one component is capitalized and exports that component: `ArtifactEditor.tsx`.
- Every other file is lower-case with dashes: `tool-display.tsx`, `change-tracker.ts`. So are the files in `components/ui/` and `components/settings/`.
- In `packages/core/src/agent/`, subsystems are grouped under `checkpoints/`, `documents/`, `mcp/`, `profiles/`, `providers/`, `streaming/`, `tools/`, and `verification/`.

## Building a release

```sh
npm run release
```

This runs the type check and the build, checks that the bundled binaries are present, and packages the app into `release/` using `electron-builder.yml`.

To build only the unpacked `.app` for a quick test:

```sh
npm run release -- --dir
```

### Signed and notarized macOS build

Without a signing identity, `tools/scripts/release.sh` builds an unsigned app. To sign and notarize, set your Apple credentials first:

```sh
export CSC_LINK=/path/to/DeveloperID.p12
export CSC_KEY_PASSWORD=your-cert-password
export APPLE_ID=you@example.com
export APPLE_APP_SPECIFIC_PASSWORD=xxxx-xxxx-xxxx-xxxx
export APPLE_TEAM_ID=YOURTEAMID

npm run release
```

### Release from GitHub Actions

Publishing a GitHub release runs [`.github/workflows/release.yml`](.github/workflows/release.yml), which builds, signs and notarizes the app for arm64 and x64, then attaches the `.dmg` and `.zip` files to the release. The app takes its version from the release tag, so tag releases as `v1.2.3`.

Add these repository secrets first (Settings → Secrets and variables → Actions):

| Secret | Contents |
|---|---|
| `CSC_LINK` | The Developer ID Application `.p12`, base64-encoded (`base64 -i DeveloperID.p12`) |
| `CSC_KEY_PASSWORD` | The `.p12` password |
| `APPLE_API_KEY_P8` | The contents of an App Store Connect team API key (`.p8`) |
| `APPLE_API_KEY_ID` | The key ID |
| `APPLE_API_ISSUER` | The issuer ID |

To test without a release, run the workflow by hand from the Actions tab. The files are then kept on the run for 7 days.

Native binaries (`@vscode/ripgrep-*`, `@ast-grep/cli-*`, `@colbymchenry/codegraph-*`, `@napi-rs/canvas-*`, `@betteroffice/pptx-native*`, `@trycua/cua-driver*`) are unpacked via `asarUnpack` in `electron-builder.yml`. The Better Office font packs (`@betteroffice/fonts-*`), which native code reads from disk, ship beside the archive in `Resources/node_modules` via `extraResources`.

## Acknowledgements

Mempengy Work is built on these open source projects. Thank you to their authors and contributors.

| Project | What we use it for | License |
|---|---|---|
| [Better Office](https://github.com/openooxml/betteroffice) | Word, Excel and PowerPoint files | Apache-2.0 (fonts also OFL-1.1) |
| [CodeGraph](https://github.com/colbymchenry/codegraph) | Code indexing | MIT |
| [ripgrep](https://github.com/BurntSushi/ripgrep) | Text search | MIT or Unlicense |
| [ast-grep](https://github.com/ast-grep/ast-grep) | Structural code search | MIT |
| [Cua Driver](https://github.com/trycua/cua) | Computer use | MIT, with MPL-2.0 parts |
| [BlockNote](https://github.com/TypeCellOS/BlockNote) | Document editor | MPL-2.0 |
| [Deep Agents](https://github.com/langchain-ai/deepagentsjs), [LangChain](https://github.com/langchain-ai/langchainjs) and [LangGraph](https://github.com/langchain-ai/langgraphjs) | Agent runtime | MIT |
| [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) | MCP servers | Apache-2.0 |
| [Mermaid](https://github.com/mermaid-js/mermaid) and [React Flow](https://github.com/xyflow/xyflow) | Diagrams | MIT |
| [shadcn/ui](https://github.com/shadcn-ui/ui) and [Lucide](https://github.com/lucide-icons/lucide) | Interface components and icons | MIT, ISC |
| [Electron](https://github.com/electron/electron) and [React](https://react.dev) | Desktop app and interface | MIT |

The full list of dependencies is in [package.json](package.json).

## License

[MIT](LICENSE) © 2026 Muhammad Aditya Hilmy. Notices for bundled third-party software are in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
