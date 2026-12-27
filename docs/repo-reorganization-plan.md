# Repository reorganization plan

This plan splits the single-package repository into an npm workspace of apps and libraries. It supports [Stage 3](./stage-3-hub-plan.md) (step 3.0 needs separate packages for modules and the SDK) and makes the code easier to change. Nothing here is implemented, and the numbers below come from a quick survey of the repository, not an audit.

## Where we are

- **One package.** A single `package.json` has 68 runtime dependencies and 18 dev dependencies. The Electron app, the headless server, the CLI and the Docker image are all built from the same tree by `electron-vite build` (three main entries: `index`, `cli`, `server`). One `tsconfig.json` covers `src`, `contrib`, `tests` and `evals`.
- **Size.** About 44k lines in `src/main`, 41k in `src/renderer`, 53k in `contrib/` (20 features), 6k in `src/shared`.
- **The Electron seam already exists.** Only about 26 files import `electron` statically (10 in `src/main`, 4 each in `contrib/browser/server` and `contrib/computer/server`, 3 in `src/main/ipc`, 3 in `src/main/dev`, 3 in `contrib/browser/dev`, 2 in `src/main/contrib-host`, 2 in `src/main/boot`, one each in `src/preload` and `src/main/platform`). The rest reaches it through `tryElectron()` and `HostPlatform`. `createHandlers` (Node) and `registerIpc` (Electron) are already split.
- **Guardrails exist as tests**, not as package boundaries: `tests/architecture.test.ts`, `database-boundary.test.ts`, and baselines for `any`, short names and copy keyed by file path.
- **The server image installs everything.** The Dockerfile runs `npm ci` for all dependencies (including the renderer's) and copies `skills/` and `src/themes/` by hand.
- **Loose ends.** 32 ad hoc `scripts/test-*.ts` files, and `bench/` and `evals/` at the top level next to `src/`.

## Target layout

```
apps/
  desktop/        Electron main entry, preload, windows, native views, electron platform adapter
  server/         http server, auth, Hub control plane, Dockerfile
  runtime/        headless compute-plane runtime (Stage 3.3)
  cli/            the `mempengy` command
packages/
  shared/         pure types and logic, the IPC contract (today src/shared)
  core/           the engine, with no Electron: agent, runs, stores, storage, sandbox, MCP, tools (today most of src/main)
  ui/             the Preact window, used by desktop and the server (today src/renderer)
  features/       today contrib/: one package with subpath exports per feature
  themes/         branding, colours, text (today src/themes)
  hub-sdk/        module contract types, conformance kit, helpers (Stage 3.0)
modules/
  authenticator-token, -oidc, -oauth2, -saml
  provisioner-docker, -kubernetes
  model-authorizer-groups
tools/
  bench/, evals/, scripts/   development-only
docs/
```

`modules/` packages depend only on `@mempengy/hub-sdk`. Each is a complete, publishable package from the start.

## Dependency rules

Enforced by a test (and Oxlint if it can express it), run before any move:

| Package     | May import                                                    | Must not import                                         |
| ----------- | ------------------------------------------------------------- | ------------------------------------------------------- |
| `shared`    | nothing in the repo                                           | Node, the DOM, Electron                                 |
| `core`      | `shared`                                                      | Electron, the DOM, `ui`, apps                           |
| `features`  | `shared`, `core` through its facade (today `src/feature-api`) | Electron (use `FeatureContext` or `HostPlatform`), apps |
| `ui`        | `shared`, `themes`                                            | Node, `core`, Electron                                  |
| `apps/*`    | any library                                                   | another app                                             |
| `modules/*` | `hub-sdk`                                                     | the rest of the repo                                    |

The two features that import Electron directly today (`browser/server`, `computer/server`) are the awkward part. They should receive a native-view or screen-control service from `apps/desktop` through `FeatureContext`, the way `HostPlatform` works, so the feature code stays Electron-free.

## Phases

Each phase is its own pull request or short series, leaves `main` green, and moves files with `git mv` so blame survives.

**Phase 0: guardrails first (small).**

- Add the import-boundary test for the table above, with a baseline of today's violations, so the moves have something to check against.
- List every Electron-importing file and decide its destination.
- Audit `scripts/test-*.ts`: turn the useful ones into real tests, delete the rest.

**Phase 1: workspace skeleton (small).**

- Root `package.json` with `workspaces`, a base `tsconfig`, per-package `tsconfig` files with project references, and `tsc -b` for typecheck.
- Nothing moves yet. This phase proves the build, `npm ci` in Docker, and `electron-builder` still work.

**Phase 2: `shared` and `themes` (medium, mechanical).**

- Move them to `packages/`, rewrite imports with a codemod (`ts-morph`), and regenerate the path-keyed baselines.
- This is the largest import rewrite, so do it before anything else moves and before other branches pile up.

**Phase 3: `core`, `desktop` and `server` (large, the key phase).**

- Move `src/main` minus the Electron files into `packages/core`. Move the Electron files, `src/preload` and `src/main/ipc/electron-ui.ts` into `apps/desktop`.
- Move `src/main/server/` into `apps/server` with its own `package.json` and Dockerfile that installs only what it needs.
- Split the dependency list: the server image should not install Electron or the renderer's packages.
- The `electron-vite` config moves with `apps/desktop`. Keep the LangChain bundling plugin and the `BUNDLED_IN_MAIN` list working.

**Phase 4: `ui` (medium).**

- Move `src/renderer` to `packages/ui`. Desktop and the server both consume its built output. The server stops depending on the repo layout to find `out/renderer`.

**Phase 5: `features` (medium).**

- Move `contrib/` as one package with subpath exports (`./huddle/main`, `./huddle/renderer`, `./huddle/shared`).
- Do not split into 20 packages yet. Split a feature only when it needs its own dependencies or its own release (likely `browser`, `computer`, `office`, `codegraph`, `lsp`).

**Phase 6: `hub-sdk` and `modules/` (small, and required by Stage 3.0).**

- Create `@mempengy/hub-sdk` and the module loader. Stage 3 modules are written as packages from day one.
- This phase only needs Phases 1 and 3, so it can start as soon as `core` and `server` are separate.

**Phase 7: tools and documentation (small).**

- Move `bench/`, `evals/` and `scripts/` under `tools/`. Update `ARCHITECTURE.md`, `AGENTS.md`, `CLAUDE.md` and `CONTRIBUTING.md`, and add a short README per package.
- Change CI to run per workspace, with the existing macOS job kept for Electron.

## Ordering against Stage 3

The minimum before Stage 3 coding is Phases 0, 1, 3 and 6. Phases 2, 4, 5 and 7 can follow in parallel with Stage 3 work. In practice, doing Phase 2 first avoids a painful rebase, so I'd run 0, 1, 2, 3, 6 and then the rest.

## Ideas beyond Stage 3

- **Features as installable packages.** Once `contrib/` is a package with a manifest, a third-party feature can follow the same module rules as authenticators: a package name in config, `apiVersion`, trusted code. The `FeatureContext` facade is already most of that contract.
- **A typed config package.** A `@mempengy/config` package with a schema for `hub.yaml` (validation errors with line numbers, and a JSON Schema for editor completion) would remove a whole class of admin mistakes.
- **Affected-only CI.** Start with `tsc -b` and `npm run --workspaces`; adopt Turborepo or Nx only if CI time becomes a problem.
- **A stricter package manager.** pnpm catches imports of undeclared dependencies, which matters once packages are published. It is a separate decision (check `electron-builder` and native modules first), so do not couple it to the reorganization.
- **Versioning.** Keep one lockstep version for every package until something is published. Add Changesets only when that starts.
- **Architecture decision records.** A short `docs/decisions/` folder for choices like these, so the reasoning outlives the plan documents.

## Risks

- **In-flight branches.** Phases 2 and 3 touch thousands of imports and will conflict with open branches. Announce a freeze, merge in-flight work first, and keep each phase small enough to land in a day or two.
- **Build quirks.** The code relies on `out/main/chunks` paths (migrations, preload), on `electron-vite` input names, on the LangChain import rewrite, and on native or WASM packages that must stay in `node_modules`. `electron-builder` packaging of workspace packages (asar, hoisting) needs a spike in Phase 1.
- **Path-keyed baselines.** The `any`, short-name and copy baselines are keyed by file path and must be regenerated mechanically in each move, not edited by hand.
- **Feature boundary leaks.** The browser and computer features show that "no Electron in features" is not yet true. Expect extra work to introduce the native-view and screen-control services.
- **Two entry points for the UI.** Desktop and web share `ui`, so a change must not rely on `window.pengy` being the Electron bridge. That is already true today and the web transport covers it, but the build now has to produce both.

## Open decisions

1. **Layout names:** `apps/` and `packages/`, with `modules/` separate, or all under `packages/`?
2. **Features:** one package with subpath exports first (recommended), or one package per feature now?
3. **Package manager:** stay on npm workspaces, or move to pnpm separately?
4. **Scope:** is `@mempengy` the right npm scope to reserve?
5. **Freeze:** how long a freeze on other branches is acceptable for Phases 2 and 3?

## As built

Differences from the plan above, found while doing the move on `refactor/workspaces`:

- Internal packages resolve through root `tsconfig.json` `paths` (`@mempengy/<name>/*`), and `tools/build/aliases.ts` turns the same paths into Vite aliases. Package `exports` are not used for source packages.
- A feature's manifest, `common/` code and copy live in `packages/shared/src/features/<id>/` because `shared` imports the manifest registry. The rest is in `packages/features/src/<id>/`.
- The renderer entry (`main.tsx`) is `apps/web`, since it wires the features. `packages/ui` stays feature-free.
- The core no longer imports features: entry points pass `mainFeatures` into `createAgent`, `createModels` and `runHeadless`.
- Electron is still imported by a short list of core and feature files (`ELECTRON_IN_CORE`, `ELECTRON_IN_FEATURES` in `tests/package-boundaries.test.ts`). The lists may only shrink. The server image therefore still installs the `electron` package.
- Known portable-code debt: the Office engine in `packages/shared` uses `node:fs` and `@napi-rs/canvas`; `themes/active-html.ts` uses `node:fs`.
- `tools/bench/stream.bench.ts` was already broken on `main` (imports a deleted module) and is outside typecheck.
