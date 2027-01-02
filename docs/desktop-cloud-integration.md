# Desktop and cloud: how they connect

How the Desktop app talks to a Mempengy server (a "cloud" in the interface, a **place** in the code), how it signs in, and where to change each part. For running the server see [self-hosting.md](./self-hosting.md) and [provisioning-guide.md](./provisioning-guide.md); for the server's sign-in see [hub-authentication.md](./hub-authentication.md).

## The idea

The window never talks to a server. It calls the Desktop main process, and the main process holds every connection, credential and retry. A cloud is another place that runs the same handlers the local app runs, so one typed channel contract serves both:

```
window (React)                 Desktop main process                      Server
api.threads.list()  ──►  places:invoke(placeId, channel, args)  ──►  POST /api/rpc  ──►  the same handler as local
        ▲                        RemoteManager / RemoteTransport              │
        └── places:event ◄── scoped events ◄── WebSocket /api/events ◄───────┘
```

The server runs the agent and owns the data (chats, artifacts, files, connectors, keys, computers). Desktop is a client. The chats on a cloud do not run on the user's machine, and a cloud's code projects run on the cloud's own computers (see the provisioning guide), not in a folder on the user's laptop.

## Code map

| Concern                                          | Where                                                                                      |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Saved clouds (id, URL, name, capabilities)       | `packages/core/src/remote/hosts.ts` (`RemoteHosts`, file `remote-hosts.json`, mode 600)     |
| One connection per cloud, library, routing       | `packages/core/src/remote/manager.ts` (`RemoteManager`)                                    |
| HTTP calls and the event socket                  | `packages/core/src/remote/transport.ts` (`RemoteTransport`)                                |
| Discovery, pairing, sign-in flows                | `packages/core/src/remote/pair.ts`                                                         |
| Identifier and event scoping                     | `packages/core/src/remote/scoped-rpc.ts`, `packages/shared/src/place-id.ts`, `place-rpc.ts`, `place-library.ts` |
| Which channel may reach a cloud                  | `packages/shared/src/ipc/routing.ts` (`coreRouting`), a feature's contract for its own channels |
| Event relay rules                                | `packages/shared/src/ipc/event-routing.ts`                                                 |
| The `places:*` channels the window calls         | `packages/shared/src/ipc/app-channels.ts`, handlers in `packages/core/src/ipc/shell.ts`    |
| The window's side (current place, routing call)  | `packages/ui/src/api.ts`                                                                   |
| Deep link and the connect prompt                 | `apps/desktop/src/index.ts` (`handlePairingLink`, `mempengy://connect`)                    |
| The server's side                                | `apps/server/src/http-server.ts`, `pairing.ts`, `byok.ts`, `hub/` (sign-in)                |

## Connecting a cloud

1. **Discovery.** Desktop fetches `GET <server>/.well-known/mempengy` (no auth, no redirects, 10 s). It must return a name, a `mode` (`server` or `hub`), an `auth` kind (`token`, `oauth` or `hub`), a version and a list of **capabilities**. Capabilities this version does not know are dropped. The address must be an HTTPS origin with no path or credentials; plain HTTP is accepted only for loopback (development).
2. **Sign-in**, by what discovery says:
   - `oauth`: Desktop starts a loopback listener, opens the system browser at the server's advertised authorize URL with PKCE, and trades the returned code at the advertised token URL. It then checks `GET /api/auth/session`.
   - `token` and `hub`: Desktop opens the server's own page in the system browser with a loopback callback, a state value and a PKCE challenge. The server signs the person in (a Hub uses its configured authenticator) and redirects to the loopback address with a one-use code. Desktop redeems it with its verifier at `POST /api/pairing/exchange` and receives a session token. Only that short code crosses the loopback.
   - **Pairing link.** A signed-in web session can create a code (`POST /api/pairing/code`, valid 60 seconds, single use, a limit on pending codes). The link `mempengy://connect?server=<https origin>&code=<43 characters>` makes Desktop ask "Connect to this cloud?" and then redeem the code. The link parser rejects any other shape, host, query key or an `http` server. Pairing requires HTTPS (or a loopback request with a challenge).
3. **Save.** `RemoteManager.saveConnection` stores the public facts in `remote-hosts.json` and the credential in the encrypted `SecretStore` under `remote:<id>` (Electron `safeStorage`; saving is refused when it is unavailable). The window gets the place's id, URL, name, mode, auth, capabilities and the authenticated user’s display name when available, never the credential. Desktop keeps one account per server origin; reconnecting replaces its credential.

A server asks for a token in `Authorization: Bearer …`. Desktop sends it only in headers, never in a URL or to the window, and every request uses `redirect: 'error'`.

Feature manifests can scope identifiers inside their chat events and saved transcript blocks. The existing channel and event routing rules apply these transforms alongside core identifier scoping, so live updates and restored history refer to the same cloud-owned entities as feature API results. The routing rules receive the transforms from the main process, keeping the preload independent of feature manifests.

## Talking to a cloud

`RemoteTransport` has two paths to one server.

- **Calls.** `POST /api/rpc` with `{ channel, args }` (and `lend`, for a call that uses a model: see "Sharing a model key"); the reply is `{ ok, result }` or `{ ok: false, error }`. Channels that return bytes use `POST /api/rpc/binary` (`BINARY_RETURN_CHANNELS`). A `Uint8Array` argument is first uploaded with `PUT /api/blobs` and sent as a blob key, which the server resolves and deletes after the call. Timeouts are 120 s, and 310 s for `mcp:signin`. The server runs the handler as the signed-in user (`runAsUser`), so a Hub's row-level security and storage limits apply exactly as for a browser.
- **Events.** One WebSocket to `/api/events` with the same bearer token and a stable `clientId`. The server sends frames `{ channel, payload }` for chat deltas, library changes and the rest. The window asks for a snapshot after attaching (`chat:attach`) and carries on from the sequence numbers in the deltas, as it does locally; see [ARCHITECTURE.md](../ARCHITECTURE.md), "How a message travels". A dropped socket reconnects after 1 s, doubling to 15 s. A `401`, or close code `1008`, ends retries and marks the place **sign-in required** until the person signs in again. Statuses are `connected`, `disconnected` and `sign-in-required`.

The server's side of the socket also drops a session whose sign-in expired, and the list of models a person lent when their last socket closes.

## Identifiers: why a cloud cannot collide with local data

Two servers can both have a chat with the same id, and a local chat can share an id with a cloud's. So every identifier that comes back from a cloud is wrapped as `pengy-place:<placeId>:<id>` (`place-id.ts`) before the window sees it, and unwrapped on the way back. Only identifiers a channel declares are touched, never message text or paths. Which arguments and results hold identifiers is part of the channel's routing entry (`ids`, `nestedIds`, `result`). A call that mixes two places, or sends a local id to a cloud, is refused (`placeForCall`, `unwrap` in `scoped-rpc.ts`). Events from a cloud are scoped the same way before `places:event` reaches the windows.

## Which channels reach a cloud

Every channel in `coreRouting` must say where it goes, so adding one without saying does not compile:

| `destination` | Meaning                                                                                       |
| ------------- | --------------------------------------------------------------------------------------------- |
| `byId`        | The place that owns the identifiers in the arguments (or the one named explicitly).           |
| `currentHost` | As `byId`, and the place the user is working in when there is no identifier.                  |
| `localOnly`   | Never leaves this computer (window management, local folders, the local app's own settings).  |

`RemoteManager.invokeScoped` refuses a `localOnly` channel for a cloud. A channel can also say `changes: 'library' | 'settings'`, so other windows are told to list again. A feature declares the same for its own `contrib:*` channels in its contract; the core never names the feature.

The library (project and chat lists) of every cloud is read with `places:libraries`; each cloud has 5 seconds, and a slow or refusing one shows "Cloud is unavailable" without failing the others.

## Capabilities

A server advertises what it can do (`byok`, `byokHttp`, `livestreamBrowser`, `nativeBrowser`, `localFolders`, `windowTearOut`, `portTunnel`, `clientBridge`, plus those a feature declares with `hostCapabilities`). The interface shows only what the place supports. For example, `places:shareKey` needs `byok`, `tunnels:open` needs `portTunnel` (a Desktop-only loopback TCP tunnel over `/api/tunnels/:threadId/:port` to a running job's port on the cloud), `clientBridge` lets Desktop opt in per cloud to expose local device capabilities (such as Computer Use and per-chat Local Browser Use) over `/api/client-bridge`, and a Desktop-only action such as opening a local folder stays `localOnly`. The server adds `byok` only when the administrator sets `PENGY_ALLOW_BYOK=true` and `byokHttp` only with `PENGY_ALLOW_BYOK_HTTP=true`. `app:environment` tells the window whether it runs as `electron` or `web`, which is how the same UI works in both.

## Sharing a model key (BYOK)

Optional and off by default (`allowByok`). A person's own provider key never rests on the cloud. It goes with the message that needs it, is held in memory for that turn only, and is let go when the chat has nothing running and nothing about to start.

**Listing the models.** When a person lends a provider (`places:shareKey`), Desktop lists that provider's models itself, with the key on their own computer (the same provider classes the cloud uses, through `lentFetch`, which only ever sends the key to the provider's own origin). The cloud is told nothing. Desktop keeps the provider and its models (`KeyLender`) and adds them to the cloud's `settings:get` and `settings:update` answers, so its picker lists them. The cloud shows no lent provider or model itself. There is nothing for the cloud to forget when it restarts or a connection drops; the list goes when the cloud is removed, or when Desktop closes.

**Sending the key with a call.** A call that can make the cloud use a model carries `lend` beside its arguments in the request body (`RpcRequest.lend`: provider, key, kind, the chosen model and variant). Which calls those are is a flag on the channel's routing (`usesModel`: `chat:submit`, `agent:send`, `agent:resume`, `agent:answer`, `agent:compact`, `agent:resumeLost`, `queue:sendNow`, `queue:resume`, `queue:release`, `comments:add`, `comments:reply`, `comments:ask`, and the Huddle's `start`, `add`, `answer`, `end`, `resume`, `keepGoing` and `removeLimit`). A feature says which of its calls those are in its contract (`usesModel`). The server refuses a `lend` on any other call, on a connection that is not private (HTTPS, or HTTP only where `allowByokHttp` is set), and one that is malformed, and the refusal does not repeat it. Desktop checks the server's live `byokHttp` capability before sending a key over HTTP. Desktop reads the key from the local settings when the call is made, so a changed key is what the cloud gets, and a call whose chosen model has lost its key on this computer is held back with a plain message instead of running on another model. A person who has chosen a model the cloud lists itself sends no `lend`.

**What the cloud does with it** (`apps/server/src/turn-keys.ts`, `packages/core/src/chat-access.ts`). The core asks a `ChatAccess` seam, once the caller is known to own the chat, to take what the request carried (`adopt`), and lets the chat go when its turn ends and nothing is sent next (`release`). Between those the key is held per chat, in memory:

- The chat runs inside its own scope, so the model it uses is the one the key came with (`settings.sessionModel`, and `sessionVariant` for the variant), whoever started the turn, and each request to the provider takes the chat's key just then (`DesktopKeys.turnFetch`), so cached models never hold a key.
- Subagents, helper calls, compaction and the title run inside the same chat scope, so they use it too. A chat started from inside another chat's turn (a worker) takes what that turn holds, for its own turn.
- A Huddle's experts are chats of their own. One started from the facilitator's turn, or by another expert's turn ending, takes that turn's key; one started by something the person does (`start`, `answer`, `end`, a message that names an expert) takes the key that call carried.
- A message that waits behind a running turn brings its key into the chat when it is queued, so it still has one when it is sent. The newest key wins.
- It is let go when a turn ends and no waiting message is sent, when a turn fails, when it pauses for an approval or a question (the answer brings its own), on shutdown. It is never written to the database, the transcript, an event, a log or a computer. A request's scope ends when the call answers, so the work it started does not take the key a second time.
- Work nobody sent a key for (a background job that wakes a chat while the person is away, a run resumed after a restart) cannot use one. A chat whose last model was a lent one is refused with a message that says to send a message from the desktop app, instead of running on another model.
- The person's choice of a lent model belongs to the app, which says it with each call, because the cloud keeps no choice (a restart or a dropped connection cannot leave it showing a model that will not run). Desktop shows the model it chose in the cloud's settings (`KeyLender.apply`).

A message waiting behind a turn that runs on a lent model is sent with the key and model the newest message carried.

`PENGY_DEBUG_BYOK=true` (chart value `debugByok`) logs, without any key, when a key is held and let go, a call is refused and why, and a request finds no key. Chats are named by a short hash.

## Server-managed models and connectors

A cloud can offer models through `PENGY_PROVIDERS_FILE` (see [self-hosting.md](./self-hosting.md)), which are used without any key leaving the server, and MCP connectors whose OAuth tokens stay on the server. A connector sign-in started from Desktop (`mcp:signin`, `providers:startDeviceAuth`) first attaches the session so the server can send the "open this page" request back; the page opens through `app:openExternal`, which Desktop accepts only for `https://` addresses.

## Signing out and removing

`places:remove` calls `POST /api/auth/logout` with the saved token, closes the connection, deletes the saved host and its secret, and tells every window (`places:changed`).

## Security rules

- Credentials stay in the main process, encrypted at rest; the window sees none.
- Never follow redirects with a token. Never put a token in a URL.
- Only HTTPS origins (loopback excepted); a pairing link must name an HTTPS server and is confirmed by the person.
- The cloud decides what a person may do. Desktop never trusts a place's data for anything but display, and wraps its identifiers so one place cannot name another's objects.

## Changing it properly

| To do this                                      | Change                                                                                                                                                     |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Add a channel that works with a cloud           | Add the handler locally (it runs on the server too), then its `coreRouting` entry (`destination`, `ids`, `result`, `changes`). Features do it in their contract. |
| Add an event the cloud sends                    | Add it to `event-routing.ts` with `scopeEvent` if it carries identifiers. Do not scope text.                                                                |
| Add a thing a server can advertise              | `HOST_CAPABILITIES` in `packages/shared/src/places.ts` (a feature uses `hostCapabilities`), set it in `apps/server/src/http-server.ts`, and gate the interface on it. |
| Add a sign-in kind                              | A server `authenticator` module ([hub-authentication.md](./hub-authentication.md)) and, for a new flow type, `pair.ts` plus the discovery `auth` value.      |
| Send a large payload                            | Use the blob path (`PUT /api/blobs`) or `BINARY_RETURN_CHANNELS`, not a bigger JSON body.                                                                  |

Do not add a second route from the window to the network, a credential to a window, or a special case for one cloud. Tests: `tests/main/pairing.test.ts`, `remote-hosts.test.ts` and `remote-transport.test.ts`.

## Client device bridge (Computer Use and Local Browser)

A server always exposes `GET /api/client-bridge?clientId=<id>` (capability `clientBridge`), authenticated with the user's Bearer token and strictly scoped to the user's own container. Desktop opens this WebSocket only when the user opts in for a cloud in Settings → Clouds (`bridgeCapabilities` in `remote-hosts.json`, off by default).

- **Multi-device routing**: The control plane (`ClientBridgeBroker`) tracks which Desktop `clientId` submitted or resumed each chat turn and routes reverse `clientCall` frames to that device (falling back to the user's most recently active connected Desktop), including across HA replicas via `Cluster`.
- **Resource bounds**: The control plane caps bridge connections (8 per user), in-flight calls (16 per user), frame size (16 MB), and call duration (120 s).
- **Computer Use**: The container runs an Electron-free proxy that exposes `computer_*` tools only while Desktop advertises `computer`. Desktop verifies user approvals from its own observed `interrupt` / `agent:resume` calls, enforces `ControlLock`, off-limits/high-risk app guards, the floating overlay, `⌃⌥⌘⎋` global Stop, and native `getDisplayMedia` preview locally.
- **Local Browser**: Once Local Browser is enabled for a cloud, cloud chats use Desktop's native `WebContentsView` by default, while the agent (via `browser: "cloud"` on `browser_open_tab` / `browser_navigate`) or the user (via the `Cloud` / `Local` switch in the Browser tab) can choose the cloud container's headless browser for any tab or chat. Desktop blocks local filesystem reads (`file://` / `pengy-file://`) for cloud chats and automatically tunnels container `localhost:<port>` addresses through `PortTunnelManager`.

## Not covered here

Desktop does not run a cloud's chats or share its local folders with a cloud. A cloud has no access to the user's machine, and `localFolders`-type actions are local only. Messages sent while the socket is down are fetched again from the server (a snapshot) once it reconnects; this was not exercised against a flaky network.
