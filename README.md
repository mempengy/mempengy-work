# Mempengy Work

Desktop agent harness built with Electron, Vite, Preact, and LangGraph, with dedicated **Work** (documents, Office, browser, visuals) and **Code** (sandboxed shell, git, LSP, `ripgrep`, `ast-grep`, background workers) modes.

## Development

```sh
npm install
npm run dev
```

Useful scripts:

```sh
npm run typecheck   # TypeScript typecheck
npm test            # Unit & integration tests
npm run build       # Build main, preload, and renderer into out/
```

### File names

- A file named after one component is capitalized and exports that component: `ArtifactEditor.tsx`.
- Every other file is lower-case with dashes: `tool-display.tsx`, `change-tracker.ts`. So are the files in `components/ui/` and `components/settings/`.
- In `src/main/agent/`, tools go in `tools/` and the code that builds, reads and checks documents and decks goes in `office/`.
- New self-contained features go in [`contrib/`](contrib/README.md), which has a step-by-step guide.

## Building a Release

Run the one-line release script:

```sh
npm run release
```

This runs `typecheck`, `build`, verifies the bundled `rg` and `ast-grep` binaries, and packages the app into `release/` using `electron-builder.yml` (`.dmg` and `.zip` on macOS, NSIS on Windows, AppImage on Linux).

### Fast smoke test (unpacked `.app` only)

```sh
npm run release -- --dir
```

### Signed & notarized macOS release

When no signing identity is set, `scripts/release.sh` builds an unsigned app automatically. For a signed and notarized macOS build, export your Apple credentials before running `npm run release`:

```sh
export CSC_LINK=/path/to/DeveloperID.p12
export CSC_KEY_PASSWORD=your-cert-password
export APPLE_ID=you@example.com
export APPLE_APP_SPECIFIC_PASSWORD=xxxx-xxxx-xxxx-xxxx
export APPLE_TEAM_ID=YOURTEAMID

npm run release
```

Native binaries (`@vscode/ripgrep-*`, `@ast-grep/cli-*`, `@napi-rs/canvas-*`, `@betteroffice/pptx-native*`, `@trycua/cua-driver*`) are unpacked via `asarUnpack` in `electron-builder.yml`. The Better Office font packs (`@betteroffice/fonts-*`), which native code reads from disk, ship beside the archive in `Resources/node_modules` via `extraResources`. MIT notices for bundled binaries are shipped in `THIRD-PARTY-NOTICES.md`.
