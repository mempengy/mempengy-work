# Show images and pre-built pages in chat

Status: built (21 Dec 2026). Checked in the app with a seeded chat, not yet with a model calling the tools.

Two tools let the agent put something on screen inside its reply: a picture, or an HTML page in a sandboxed iframe (a protein viewer, a plot you can zoom, a small simulation). The page is built beforehand, as files, and the frame has no network access. Neither tool asks for permission.

## Tools

```ts
show_image({ path: string, alt: string, caption?: string })

show_frame({ title: string, path: string, files?: string[], height?: number })
// path: a built .html file
// files: what the page loads (scripts, styles, data), in the same folder as path or below it
// height: starting height in px, clamped to 120–720 (default 360)
```

All paths are in the chat's folders. There are no URLs and no inline HTML. The model gets back one line ("Shown to the user") or a precise error. File contents never enter the context.

A library such as Nightingale is bundled into local files first, with its data saved beside it. The agent does that with the shell, where installing and downloading already go through the usual permission rules.

## Permission

Both tools get effect `internal` in `src/shared/policy.ts`, for work and code chats, so `allow` in every permission mode, plan mode included. Sub-agents do not get them.

| Risk | Limit |
|---|---|
| Frame code reaches the app | `sandbox="allow-scripts"` without `allow-same-origin`. No preload, no Node, no app origin |
| Frame loads or sends over the network | The frame's CSP allows only `pengy-frame:`, `data:`, `blob:` and inline. The main process also cancels any other request from a frame |
| Frame navigates away with data in the URL | The app's CSP has `frame-src pengy-frame:` |
| Frame sends data by WebRTC | **Open, see below** |
| Frame asks for camera, mic, location | No `allow` attribute; the permission handler refuses the frame scheme |
| Tool reads a secret file | Paths are confined to the chat's folders (symlinks resolved), and `sensitivePath` matches are refused |
| Frame imitates an app prompt | A header outside the frame shows the title and marks it as agent-made |

## How it works

1. The tool checks the paths and copies the files to `<userData>/shown/<uuid>/`, up to 25 MB. The chat still shows them after the originals change or are deleted.
2. The stream normalizer emits a `show` event when the call ends without error, as it does for `a2ui_show`.
3. The transcript gets a `show` block, drawn by a new `ShownBlock.tsx`.
4. A `pengy-frame://<uuid>/` protocol serves the folder with its own CSP header. A `srcdoc` frame, as in `HtmlPreview.tsx`, would inherit the app's CSP and could not load the files.
5. The app's CSP in `index.html` gains `frame-src pengy-frame:` and `img-src pengy-frame:`.

The frame reports its content height with `postMessage`. The app accepts only that message and clamps the value. Frames load when scrolled into view. The transcript is virtualized past 40 rows, so a frame scrolled far away reloads and loses its state.

`show_image` is always offered. `show_frame` joins the `visuals` group in `tool-groups.ts`, and the group guide says when to use it over `a2ui_show` and `html_create`.

## Changes

| File | Change |
|---|---|
| `main/agent/show-tools.ts` (new) | The two tools |
| `main/shown.ts`, `shown-protocol.ts` (new) | Storage and CSP; protocol and request block |
| `main/index.ts` | Register the scheme and tools |
| `shared/policy.ts`, `events.ts`, `transcript.ts` | Policy entries, `show` event and block |
| `main/agent/stream-normalizer.ts`, `tool-groups.ts` | Emit the event; group and guide |
| `renderer`: `ShownBlock.tsx` (new), `Blocks.tsx`, `index.html`, `dev/fakeBackend.ts` | Rendering and CSP |

Deleting a chat removes its `shown` folders, except those a fork still refers to.

## Spike results (partial)

A throwaway app on Electron 45.8.2, with a sandboxed `pengy-frame://` frame and local test servers. It was stopped before the second round.

| Check | Result |
|---|---|
| `details.frame` in `onBeforeRequest` names the frame for fetch, image, beacon, WebSocket and blob worker requests | Yes, so they can be cancelled |
| Nested iframe, `window.open`, form submit | Blocked |
| `location.href = ...` to another host | Blocked by the parent's `frame-src`; nothing reached the server |
| WebRTC | **Not blocked.** STUN packets reached a local UDP server despite the CSP |
| Preconnect | No connection seen, but there was no control run, so this proves nothing |

Not tested: Nightingale, WebGL, module scripts and `fetch` from `pengy-frame://`, DNS prefetch, and any WebRTC fix.

## Checked in the app

A picture, a probe page (web and local requests blocked, no access to the app) and a bundled Nightingale page (navigation, sequence, track, and the structure viewer loading a local file through `model-url`) all drew from `pengy-frame://`.

Bundling Nightingale with esbuild needs `ignoreAnnotations`: its packages claim to have no side effects, so the component registrations are dropped otherwise.

## Known gap, left open

WebRTC gets past the frame's CSP and the request block (decided 21 Dec 2026 to leave it). "No network access" is therefore not fully true: a page written by a prompt-injected agent could send data out with no prompt. Untried fixes: CSP `webrtc 'block'` and `webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')`.

## Not in the first version

- Any network access from a frame.
- The agent seeing the result, such as console errors or a screenshot.
- The frame sending input back to the chat.
- Opening a shown frame in the side pane.
