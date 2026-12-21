# Ask about an area of the browser

Status: built (21 Dec 2026). Checked in the renderer preview with the fake backend, not yet in the Electron app.

The user drags a box over a page in the browser pane, types a question in an "Ask [persona]" popup, and the cropped picture and the question go to the chat at once.

## Flow

1. Click the area-select icon in the browser toolbar (tooltip: "Ask about an area of the page"), next to the take-over icon. `Esc` or a second click leaves the mode.
2. The page freezes to a picture with a crosshair cursor. Drag to draw a box; everything outside it dims.
3. On release, a popup opens next to the box: an "Ask Pengy" title (the persona name from settings), a textbox with example questions as its placeholder, and a send button. `Enter` sends, `Shift+Enter` adds a line, `Esc` cancels. Dragging again replaces the box.
4. On send, the mode closes, the page comes back, and the message appears in the chat with the crop attached. If the agent is busy, it joins the queue, like a typed message.

## Decisions

| Question | Choice | Why |
|---|---|---|
| Where to draw | Over a screenshot in our own UI, with the native view hidden | A `WebContentsView` paints above HTML, so nothing of ours can sit on top of the live page |
| Not injected into the page | No overlay script in the site | The site could read the prompt, fake the popup or send on the user's behalf |
| When to capture | On entering the mode, not on send | What the user marks is exactly what is sent, even if the page or the agent moves on |
| Cropping | In the renderer, on a canvas | No new IPC channel: `browser:screenshot` already returns a PNG |
| Send path | `attachments.add`, then the same send-or-queue path as the chat box | Vision handling, history, rewind and fork work unchanged |
| Draft in the chat box | Left alone, including its pending files and quotes | The popup is its own message |

## Message

- Attachment: `browser-area.png`, the crop only. Scaled down so the long side is at most 2000 px, which also keeps it under the 8 MB image limit.
- Text: the question, then one line: `(Selected area of https://host/path, browser tab b_1a2b3c)`. The query string and fragment are dropped, since they can hold tokens. The page title is left out because the site writes it.

## Changes

| File | Change |
|---|---|
| `renderer/src/components/rightpane/BrowserTab.tsx` | Toolbar button; `BrowserSlot` hides the native view while selecting (`visible && !selecting` into the freeze tick) |
| `renderer/src/components/rightpane/AreaAsk.tsx` (new) | Picture, drag box, popup, keys |
| `renderer/src/lib/area.ts` (new) | Pure functions: normalise the box, slot points to image pixels, popup position, output size, message text |
| `renderer/src/agent.ts`, `components/ui/tooltip.tsx` | `queueMessageTo(chat, …)`; a `side` option for tooltips, so they open away from the native view |
| `renderer/src/dev/fakeBackend.ts` | A fake `browser:screenshot`, so the UI can be tried without Electron |
| `tests/` | Unit tests for `area.ts` |

No main process changes are expected.

## Edge cases

- **Order of hiding:** take the screenshot and decode it first, show it, then hide the view, so there is no blank flash.
- **Retina:** map with `image.naturalWidth / slotWidth`, not `devicePixelRatio`.
- **Pane resized, tab or chat switched:** cancel the mode. The question typed so far is lost.
- **Tiny box** (under 8 px): treated as a click, no popup.
- **Model without vision** (`shared/vision.ts`): the button is disabled with a tooltip saying why.
- **No chat yet:** cannot happen, since a browser tab belongs to a chat.
- **Queue full or send fails:** keep the popup open with the text, show the notice, and remove the stored attachment.
- **Agent using the tab:** selecting is allowed. It works on the frozen picture and does not pause the agent.
- **HTML dialog or menu opens:** unaffected, since the picture is ordinary HTML.

## Steps

1. `area.ts` and its tests.
2. `AreaAsk` and the toolbar button, tried in the browser with the fake backend.
3. Wire up sending and queuing.
4. Check in the real app: retina crop accuracy, a scrolled page, a busy agent, a non-vision model.

## Later, not in this version

- A keyboard shortcut. Keys typed while the page has focus go to the page, so it needs main-process handling.
- Several boxes, or arrows and highlights on the picture.
- Sending the text or element refs under the box, so the agent can click what the user marked.
