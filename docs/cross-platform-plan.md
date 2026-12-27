# Windows and Linux: assessment and plan

Written 2026-12-23 from reading the code at `f6e5083`, and revised the same day to include computer use. Nothing here was run on Windows or Linux, so items marked **(verify)** are expectations, not results.

## Summary

The app should package for both systems: `electron-builder.yml` already has `win` and `linux` targets, and the lockfile holds x64 and arm64 native packages for both **(verify by building)**. A package built today would not be usable:

1. **Windows: no command can run.** Every command is started with `/bin/sh` (`packages/core/src/sandbox/local.ts`).
2. **Windows and Linux: commands fail by default.** The sandbox is on by default, the only engine is macOS Seatbelt, and the manager refuses to run without one. This covers `bash`, background jobs, checks and language servers.
3. **Windows and Linux: the window is laid out for macOS.** It reserves space for traffic lights, shows Electron's default menu bar, and several shortcuts only answer to Cmd.

Computer use is in scope for both. Cua Driver supports them, but our layer above it is written for macOS, so it needs its own work (see [Computer use](#computer-use)).

Documents, decks, chat, providers, the built-in browser, search and git look platform-neutral.

## Feature completeness

| Feature                                               | Linux today                                 | Windows today                             | Plan for the first release                            |
| ----------------------------------------------------- | ------------------------------------------- | ----------------------------------------- | ----------------------------------------------------- |
| Chat, documents, Office files, browser, MCP over HTTP | Should work                                 | Should work                               | Test                                                  |
| File tools                                            | Should work                                 | Should work **(verify path separators)**  | Test                                                  |
| Search (ripgrep, ast-grep, CodeGraph)                 | Should work                                 | Should work                               | Test                                                  |
| Shell commands, jobs, checks, LSP                     | Fail until sandbox is turned off            | Fail always                               | Fix (blocker)                                         |
| Command sandbox                                       | Missing                                     | Missing                                   | Linux: bubblewrap. Windows: none, say so              |
| MCP and plugin servers over stdio                     | Should work                                 | `npx`-style `.cmd` launchers **(verify)** | Test                                                  |
| Saved API keys (`safeStorage`)                        | Depends on a keyring                        | Should work (DPAPI)                       | Handle "no keyring"                                   |
| Git changes, snapshots, workers                       | Should work                                 | Symlink restore needs a fallback          | Fix                                                   |
| Computer use                                          | Off (Mac-only gate)                         | Off (Mac-only gate)                       | Support Windows and Linux X11                         |
| `mempengy` command, open folder from the system       | Missing                                     | Missing                                   | Folder argument on launch; installer adds the command |
| "Open in" (editors, terminal)                         | Empty list                                  | Empty list                                | Later                                                 |
| Move data between computers                           | Workspace paths not remapped across systems | Same                                      | Fix                                                   |

### Shell (Windows)

Use **Git Bash**, found at launch, and ask the user to install Git for Windows when it is missing. Git is needed for the Code mode features anyway, and the prompts, the read-only command check (`agent/read-only-shell.ts`), `withPipefail` and the destructive-command rules all assume a POSIX shell. PowerShell would mean rewriting each of them.

Also needed:

- **Environment:** `scrubbedEnv()` passes only `PATH`, `HOME` and `LANG`. Windows programs also need variables such as `SystemRoot`, `USERPROFILE`, `TEMP`, `APPDATA` and `PATHEXT`. Keep it an allowlist.
- **Stopping processes:** `process.kill(-pid)` does not work on Windows, and the fallback stops only the shell. Use `taskkill /T /F`.
- **Spawn options:** `detached: true` can open a console window. Set it per platform, with `windowsHide`.
- **Prompt:** tell the model it is on Windows with Git Bash and should write paths with `/`.

### Sandbox

- **Linux (done in stage 3, step 5; see `docs/stage-3-roles-and-topology-spike.md`):** add a bubblewrap `SandboxProvider` with the same rules as Seatbelt. Two catches: some distributions (Ubuntu 23.10 and later) restrict the user namespaces it needs, so `isAvailable()` must try a real run; and a network-off sandbox cannot reach the registry proxy on the host's loopback, so package installs need either a socket bridge or network approval.
- **Windows:** ship without one. Default the setting to off where no engine exists, and say plainly that commands are not confined.
- **Without a sandbox**, Ask and Auto-edit modes ask before every command, which is safe. **Auto mode runs any command, unconfined, without asking.** Recommended: keep the mode and show a warning when it is chosen on a system with no sandbox.
- Extend the hidden paths (`defaultDenyReadPaths`) with Linux keyrings and browser profiles.

### Window and input

- `window.ts`: use `hiddenInset`, `vibrancy` and the transparent background on macOS only. Elsewhere use `titleBarStyle: 'hidden'` with `titleBarOverlay`, a solid background, and no menu bar.
- `layout.ts`: `TRAFFIC_LIGHT_W` and `HEADER_COLLAPSED_PL` depend on the platform. The right side needs room for the Windows and Linux window buttons.
- `App.tsx:71` and `RightPane.tsx:21`: sidebar, panel, back, forward and reopen-tab take Cmd only. Accept Ctrl on other systems. `flow-editor/keyboard.ts` already does.

### Smaller items

- `snapshots.ts`: `symlinkSync` throws on Windows without Developer Mode.
- `transfer/import-rows.ts:139`: paths are remapped using this machine's separator, so a Mac backup restored on Windows keeps Mac paths.
- Renderer code splits paths on `/` (`data.tsx:235`, `tool-words.tsx`, `approval-words.ts`). Check which of these receive native paths.
- `checks/java.ts`: no Windows JDK folders.
- `index.ts`: on Windows the data folder is under Roaming `%APPDATA%`. Decide before the first release whether chat history belongs in `%LOCALAPPDATA%`; moving it later needs a migration.
- `workers/store.ts`: cloning `node_modules` is macOS-only. Workers install their own elsewhere; no change needed.

## Computer use

The driver ships for both systems, and `boot/computer.ts` is what keeps it off. Removing that gate alone would give a broken and unsafe feature. The driver facts below come from Cua's [platform support page](https://cua.ai/docs/cua-driver/concepts/platform-support), its source on `main` (we pin 0.82.1, so confirm against that) and [trycua/cua#6823](https://github.com/trycua/cua/issues/6823). None of it was run.

### What breaks

| Area                                                 | macOS assumption                                                                | On Windows and Linux                                                                        | Change                                                    |
| ---------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Reading a window (`results.ts`)                      | Outline rows are matched on `AX…` roles                                         | Roles are `Button` (Windows) and `push button` (Linux), so **the model sees no elements**   | A parser per platform that maps to one shape              |
| Other role checks                                    | `AXWindow`, `AXMenu`, `Sheet`                                                   | Cursor placement, menu hiding and dialog detection stop working                             | Same mapping                                              |
| App identity                                         | Bundle id                                                                       | Windows: `.exe` path or package family name. Linux: desktop file id. Either can be empty    | Normalise into an `appId`; no id means off limits, as now |
| High-risk and off-limits apps (`shared/computer.ts`) | Lists of bundle ids                                                             | **Nothing matches, so a terminal or password manager counts as an ordinary app**            | A list per platform, with tests                           |
| Opening an app (`observe.ts`)                        | `launch_app {bundle_id}`                                                        | Linux ignores `bundle_id`; Windows wants a path or AUMID                                    | Build the arguments per platform                          |
| System key chords (`guard.ts`)                       | Only checked with Cmd                                                           | Misses Alt+F4, Win+L, Win+R and others                                                      | Rules per platform; refuse any Windows or Super key chord |
| Menu commands                                        | `computer_menu` works in the background                                         | Windows: brings the app to the front every time. Linux: background, or refused              | Do not offer `computer_menu` on Windows                   |
| Stop shortcut and labels                             | Control+Option+Command+Escape, ⌃⌥⌘⎋                                             | No Command key                                                                              | A shortcut and label per platform                         |
| Permissions                                          | Accessibility and Screen Recording                                              | No such grants, but `supported` is macOS-only                                               | Report supported and granted; hide the permission UI      |
| Overlay and cursor                                   | Screen points                                                                   | Windows display scaling can put the driver's pixels off from Electron's points **(verify)** | Convert with `screen.screenToDipPoint`                    |
| Live window card                                     | Driver window id equals the capturer's                                          | Expected on Windows and X11 **(verify)**; not on Wayland                                    | Fall back to the last screenshot                          |
| "Show app" (`open -b`)                               | macOS command                                                                   | Fails                                                                                       | Use the driver to raise the window, or hide the button    |
| Prompts and tool text                                | "bundle id", `com.apple.calculator`, "menu bar", "System Settings", `osascript` | Wrong words and examples                                                                    | Fill them in per platform                                 |
| Shell guard (`desktop-control.ts`)                   | `osascript`, `screencapture`, `open -a`                                         | Misses PowerShell `SendKeys`, `xdotool`, `ydotool`                                          | Add patterns; it stays guidance, not a boundary           |

### Safety lists

This is the part to get right first. Each system needs:

- **High-risk:** terminals and script hosts (Windows Terminal, `cmd`, PowerShell, GNOME Terminal, Konsole), editors, browsers, password managers, system settings (including the Registry Editor, Task Manager and File Explorer, which can all start programs) and other AI agents.
- **Off limits:** Mempengy itself, matched by its Windows and Linux ids as well as by process id.
- Matching on the normalised id, ignoring case on Windows.

As on macOS, the lists cannot be complete. Computer use stays behind "Ask first".

### Limits to state in the app

- **Windows can take the foreground.** Besides menus, #6823 (open) reports that right-clicks, expanding a control, and typing at a point in a covered window can do the same. "Apps stay in the background" (`settings.ts`, `ruleStop`) is not true there; reword it.
- **Elevated apps** (running as administrator) cannot be driven.
- **Linux Wayland** is the default on many distributions. Apps running through XWayland work; native Wayland apps mostly allow only accessibility actions. Keep `CUA_DRIVER_RS_ENABLE_WAYLAND` off for the first release.
- **Our own windows on Wayland:** an app cannot place or restack windows there, and global shortcuts are unreliable, so the cursor, the pill and the stop shortcut may not work. Test running Mempengy under XWayland (`--ozone-platform=x11`). Do not enable computer use on a system where no stop control can be shown; the Stop button in the chat is not enough while another app is in front.

### Order of work

1. **Spike on each system** (as done for macOS on 21 Dec): the SDK loads in the packaged app, records what `list_apps`, `list_windows` and `get_window_state` really return, then background click and type, the overlay, the live card and Stop. Save the output as test fixtures.
2. **Platform module** in `computer/`: parser, app identity, safety lists, key and menu rules, launch arguments, wording.
3. **UI and overlay:** settings page, access card, shortcut, cursor placement.
4. **Real-app tests** on Windows 11, Ubuntu X11 and Ubuntu Wayland: a calculator, a text editor, one Electron app, and refusal of a terminal and of Mempengy.

## Copy correction

**Approach:** use "this computer" and "your computer" on every system, so most strings need no platform logic. Where the name really differs, choose by platform in one helper that the copy files call.

### Reword to "computer"

| File (under `packages/themes/src/pengy-default/copy/en/`) | Strings                                                                                                                                                                                |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `onboarding.ts`                                           | "right here on your Mac"                                                                                                                                                               |
| `chat.ts`                                                 | "use other apps on this Mac", "Full access to your Mac", "Run this on your Mac?", "another app on your Mac"                                                                            |
| `settings.ts`                                             | "keeps on this Mac", "keys stay on this Mac" (2), "work in other apps on this Mac", "programs on your Mac", "private file on this Mac", "linked from your Mac" (2), "outside this Mac" |

Outside the theme: `agent/prompts.ts:84` ("apps on this Mac"; only sent where computer use exists).

### Needs a per-platform value

| String                                                                             | macOS               | Windows                                | Linux               |
| ---------------------------------------------------------------------------------- | ------------------- | -------------------------------------- | ------------------- |
| Shortcut labels (`sidebar.ts`, `app.ts`, `editor.ts`, `common.ts`)                 | ⌘K, ⇧⌘Z             | Ctrl+K, Ctrl+Shift+Z                   | same as Windows     |
| "Show in Finder" (`chat.ts`, `editor.ts`)                                          | Show in Finder      | Show in Explorer                       | Show in folder      |
| Keychain note (`settings.ts:465`)                                                  | your Mac's Keychain | Windows encryption                     | your system keyring |
| Sign-in token note (`connectors.tsx:289`, hard-coded English: move into the theme) | macOS Keychain      | Windows encryption                     | your system keyring |
| Slash menu badges (`DocSlashMenu.tsx`)                                             | ⌘⌥1                 | as the editor writes them **(verify)** | same                |

### Hide instead of reword

Hide on Windows and Linux: the permission rows and notes on the Computer use settings page and the access card ("macOS permissions", "Accessibility", "Screen Recording", "Open System Settings"), and the command line section (already hidden).

The rest of the Computer use page stays. "Only available on a Mac" becomes the reason it is unavailable on this system, ⌃⌥⌘⎋ comes from the platform helper, and `ruleStop` and `ruleHighRisk` need wording that is true there.

### Project pages

- `README.md`: platform badge, "runs on your Mac", install steps, uninstall paths, "You need macOS", signing and release sections.
- The website (work.mempengy.com) is outside this repository. Update it when builds are published.

To keep it from coming back, add a test that fails when `copy/` contains "Mac", "Finder" or "⌘" outside the platform helper.

## Packaging and release

- **Targets:** Windows x64 `nsis`; Linux x64 `AppImage` and `deb`. Add arm64 after x64 works.
- **Metadata:** `deb` needs a maintainer and homepage, which `package.json` does not have.
- **Ubuntu 24.04:** Electron AppImages can fail to start because of the same user namespace restriction. The `deb` avoids this **(verify)**.
- **Signing:** unsigned Windows installers trigger SmartScreen warnings. Azure Trusted Signing or a code signing certificate fixes this; check eligibility early.
- **Cua Driver:** confirm the unpacked `.dll` and `.so` load from the packaged app, and which glibc version the Linux library needs.
- **CI:** build each system on its own runner, since npm installs native packages for the host only. Add Windows and Linux jobs to `check.yml` and `release.yml`.
- **Scripts:** `release.sh` and `predev` call `sh`. Confirm both run on a Windows runner.
- **Tests:** several use `/bin/sh`, `chmod` and symlinks, and need skips or Windows equivalents.

## Plan

| Step | Work                                                           | Size | Done when                                                   |
| ---- | -------------------------------------------------------------- | ---- | ----------------------------------------------------------- |
| 1    | Add Linux and Windows CI jobs for typecheck, test and build    | S    | Failures are listed; this replaces the **(verify)** guesses |
| 2    | Platform helper, copy changes, shortcuts, window chrome        | M    | No Mac wording or dead space on either system               |
| 3    | Sandbox default and warnings where no engine exists            | S    | Linux Code mode runs commands on a fresh install            |
| 4    | Windows shell: Git Bash, environment, process stopping, prompt | L    | Commands, jobs, checks and LSP work on Windows              |
| 5    | Fix the items found in step 1 and under "Smaller items"        | M    | Tests pass on all three systems                             |
| 6    | Packaging, release workflow, README                            | M    | A release attaches installers for all three                 |
| 7    | Computer use spike on Windows and Linux                        | M    | We know what each system returns and which parts work       |
| 8    | Computer use: platform module, safety lists, UI                | L    | Real-app tests pass on Windows and Ubuntu X11               |
| 9    | Bubblewrap sandbox for Linux                                   | L    | Sandboxed commands behave as on macOS                       |

**Release order:** Linux can ship as a preview after steps 1-3 and 6, with the sandbox off and labelled as such. Windows follows step 4. Computer use (steps 7 and 8) can start once step 1 is done; step 7 is worth running early, because its results may change step 8. Keep the gate closed on a system until its safety lists and tests are in. Step 9 can come last.

## Decisions to make

1. **Windows shell:** require Git for Windows (recommended), or support PowerShell.
2. **Windows without a sandbox:** ship with a warning (recommended), or wait for one.
3. **Computer use release:** hold the first Windows and Linux releases for it, or ship it in a later update (recommended, since it depends on the spike).
4. **Windows signing:** sign from the first release, or ship unsigned as a preview.
5. **Wayland:** support XWayland apps only at first (recommended), or also turn on Cua's native Wayland routes.
