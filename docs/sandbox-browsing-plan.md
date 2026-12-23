# Plan: open sandbox servers and files in the browser

Status: implemented. Where the code differs from the text below: a public page may still send a tab to the chat's own server (it may not load from it or post into it), and the end-to-end check was run from a throwaway harness, not added to `dev/browser-actions.ts`.

## Problem

The agent cannot look at what it built. The browser tools refuse `file://` and every local or private address ([address.ts](../src/main/browser/address.ts)), so the agent falls back to headless Chrome in the shell.

## What gets allowed

- A server that one of **this chat's running jobs** (the `bash_start` tool) is listening with, on `localhost`, `127.0.0.1` or `[::1]`.
- A file inside the chat's folder or one of its added folders.

Everything else local stays blocked: your own Postgres or admin panels, other chats' servers, the app's own ports, LAN addresses, and files elsewhere on disk.

## What we found

Tested with `sandbox-exec` on this Mac:

1. With network off (the default), a sandboxed process **cannot listen at all** (`EPERM`). Allowing the browser is not enough; the sandbox profile has to change too.
2. Allowing `network-bind` and `network-inbound` on `localhost` makes listening work, while connecting out to a host service still fails.
3. That `localhost` filter also lets the process listen on `0.0.0.0` and the LAN address. Seatbelt did not narrow it to loopback.
4. `lsof` can list the listening ports of a job's process group.

From reading the code: `checkAddress` runs only when a URL is typed or passed to a tool. Redirects, link clicks and requests made by a page are not checked, so a public page can already reach `localhost`.

## Design

### 1. A `listen` flag on `bash_start`

The `bash_start` tool gets `listen: true`, beside `network` and `unsandboxed`. It lets the job accept connections and nothing more.

**Sandbox.** `SandboxCallOptions` and `SandboxPolicy` get `listen`. With it and network off, [seatbelt.ts](../src/main/sandbox/seatbelt.ts) adds the two rules from finding 2. Outbound rules do not change.

**When it asks.** Like `network`, but only when it would change something: the sandbox is on, network is off, the command is not asking for `network` or `unsandboxed` (both already allow listening), and the chat has not allowed it yet.

| Mode         | A job with `listen: true`                               |
| ------------ | ------------------------------------------------------- |
| Ask          | Asks, even if the command is on the project's allowlist |
| Accept edits | Asks                                                    |
| Auto         | Runs without asking                                     |
| Plan         | Refused, as `bash_start` is today                       |

**Changes needed**

- [policy.ts](../src/shared/policy.ts): a `listen` fact in `Context`, used by the `shell` row. `mayAsk` and `planMayAsk` build a `Context` too.
- [command-allow.ts](../src/shared/command-allow.ts): `commandAllowed` returns false for `listen`, as it does for `network`.
- [permissions.ts](../src/main/agent/permissions.ts): compute the fact and hold the call, as for network.
- "Allow for this chat" must remember listening separately. Today any chat-wide answer in [runs.ts](../src/main/runs.ts) grants network, which would turn a yes to listening into full network access.
- The approval card says what is being allowed: "Let this server accept connections? Devices on your local network may be able to reach it."
- A job that fails with `listen EPERM` gets a note in `bash_output`: retry with `listen: true`. Today that error reads as a filesystem block.

Consequence of finding 3: a dev server that binds `0.0.0.0` is reachable from your local network while it runs. The card is where you learn that, except in Auto mode.

### 2. Know which ports belong to the chat

Add `JobManager.listeningPorts(threadId)`: for each running job, ask `lsof` for TCP listeners in its process group. A port counts only if every listener on it belongs to this chat's jobs.

Do not use `detectPort` for this. It reads the job's output, so a job could print `localhost:5432` and be given your database.

Cache the answer briefly and clear it when a job ends, so a freed port is not left open.

### 3. One guard for every request

Add `browser/guard.ts`, attached with `webRequest.onBeforeRequest` to the browser's session (`persist:pengy-browser`). It sees navigations, redirects, subresources and WebSockets. It finds the chat from the tab (`webContentsId`).

- Local target: allow only if the port is in that chat's list. Requests with no tab (service workers) are refused.
- Public page asking for a local target: refuse.
- Page from a local server or a file, while the chat's sandbox network is off: allow only its own files and this chat's local ports. Otherwise a page could send workspace content out, which a sandboxed command cannot do.

`checkAddress` stays as the early, readable error for typed URLs, and takes the same answer instead of `allowLocal`.

### 4. Serve files without `file://`

Register a `pengy-file://` scheme on the browser's session. Add it to the existing `registerSchemesAsPrivileged` call in [shown-protocol.ts](../src/main/shown-protocol.ts), since Electron accepts that call once.

- `browser_navigate` and `browser_open_tab` take a path (`slides/index.html`) or a `file://` URL and turn it into `pengy-file://<token>/slides/index.html`. The token is random and maps to one chat's folder.
- The handler checks each request with `inWorkspace` (which follows symlinks), and refuses `.git`, `sensitivePath` matches such as `.env`, and the sandbox's deny-read paths.
- Relative assets work, and edits show on reload.
- The pane's address bar shows the path, not the token.

### 5. Tell the agent

- Tool descriptions and prompts: to view a server, start it with the `bash_start` tool with `listen: true` and open its `localhost` address; to view a file, pass its path to the `browser_navigate` tool.
- Error text says why: "No job in this chat is listening on port 3000. Start the server with the bash_start tool and listen: true."
- A page load reports what the guard blocked, so a missing font or script is not a mystery.

## Limits

- A server that detaches from its job's process group is not recognised. Run it in the foreground under `bash_start`.
- Only `bash_start` takes `listen`. A server started with `&` inside the `bash` tool is not a job, so it stays blocked.
- A sandboxed command still cannot connect to a job's server (`curl localhost:3000` fails). Opening that up would open every local service, so it is left out.
- A public hostname that resolves to a local address still passes. Resolving each host in the guard would close this and can follow.
- WebRTC gets past request filtering, the same known gap as shown frames.
- A service worker's request has no tab. It is refused for local targets, and for public ones only when its referrer is a local page.

## Decisions for you

| Question                                                              | Recommendation                                              |
| --------------------------------------------------------------------- | ----------------------------------------------------------- |
| Should Auto mode ask before a job listens, given the LAN exposure?    | No, treat it like `network`, which Auto does not ask about. |
| With sandbox network off, block CDN fonts and scripts on local pages? | Yes, matching what commands may do.                         |
| Jobs that run unsandboxed (sandbox off, or approved): same access?    | Yes, they are still this chat's jobs.                       |
| Should your own typing in the address bar reach any local address?    | Not in this change. The agent can read tabs you open.       |

## Order and tests

1. Guard, with `checkAddress` using it. This also closes the redirect and subresource gap. Tests: another chat's port, a port held by an outside process, redirect to local, public page fetching local.
2. The `listen` flag: sandbox rules, policy, approval card. Tests: profile text, each mode, an allowlisted command with `listen`, a chat-wide yes that does not grant network, and a real job that listens on macOS.
3. Port ownership. Tests: ownership is dropped when the job ends.
4. `pengy-file://`. Tests: `../`, symlink out of the folder, `.env`, `.git`, another chat's token.
5. Prompts, tool descriptions and error copy, then an end-to-end run in `dev/browser-actions.ts`: start a server, open it, open an HTML file.
