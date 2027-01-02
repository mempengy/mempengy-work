# Contract between the control plane and a user's container

Status: **the agreement Phases 2 and 3 of [the design](./spike-agent-in-container.md) are built against.** Both sides import `packages/core/src/container/protocol.ts`. When code shows a rule here to be wrong, change this page and that file first.

## Switching it on

The agent-in-container control plane is the server's sole mode. It needs PostgreSQL (`PENGY_DATABASE_URL`), `PENGY_SECRET_KEY`, and a provisioner (`PENGY_PROVISIONER=process|docker|kubernetes`) and says so at start if one is missing. Desktop keeps working locally as before.

## Who does what

| Control plane (`packages/core/src/container/control/`) | Container (`packages/core/src/container/runtime/`)                 |
| ------------------------------------------------------ | ------------------------------------------------------------------ |
| Windows, sign-in, and every window call's first answer | The agent loop, tools, project files, jobs, features' working half |
| All kept data, features' data halves                   | Copies in memory of what it needs, read again after a reconnect    |
| Secrets, the gateway, git credentials                  | Never sees one, apart from what a command connector is given       |
| Leases, starting and stopping, deciding who is idle    | Saying what is running, saving work, exiting when told             |

There is one container per user and one user per container.

## Joining

1. The control plane raises the user's epoch in `container_leases`, makes a one-use join token (hash kept, 2 minutes) and asks the provisioner for a container with `PENGY_CONTAINER_HUB_URL` and the token. The process reads the token from the first line of its standard input, so that nothing in `/proc/<pid>/environ` holds it. A provisioner that can only set variables starts the image's agent command, which moves `PENGY_JOIN_TOKEN` to standard input before the process replaces the shell.
2. The container posts the token, its protocol version and its image version. It gets a credential, its epoch and the address of the server that holds it. It takes the token out of its environment and keeps the credential in memory, outside project folders. The agent can still get at it; everything below assumes so.
3. It opens the event connection, says `hello`, reads `setup.read`, restores nothing yet, and says `ready`. Calls wait in the control plane until then.
4. Wrong version: refused with `version`. The control plane starts one with the configured image, once, and otherwise tells the person that the image does not fit the server.

The credential is an opaque random value, kept as a hash with the user, the container and the epoch. Every request is looked up by it. **The owner never comes from a message.**

## Data calls

`POST /api/container/operations` carries one request as `data/wire.ts` writes it and answers one response. The table is the core's, every feature's (`<feature>/<family>.<method>`) and `ContainerData`. An operation that a window may use and a container may not is not in it. Left out, as `REFUSED_OPERATIONS` in `container/control/operation-set.ts` lists them: `usage.record` (the gateway counts); `threads.setPermission`, `threads.setSandbox`, `threads.move`, `threads.moveWorkspace`; `attachments.add`, `attachments.remove`, `artifacts.remove`; creating, renaming, updating and deleting workspaces and projects (`projects.createWorkspace`, `renameWorkspace`, `deleteWorkspace`, `createProject`, `updateProject`, `deleteProject`); every feature's `rows.import` and `backup.export`.

- **In one transaction, for every write:** the user's lease row is read with a lock and its epoch compared; the write's ID is recorded; the operation runs; its answer is kept with the ID. A lower epoch is refused with `replaced`. An ID seen before gives the kept answer and does nothing. The same ID with a different request is refused. A write that fails is undone whole and its ID is not kept, so the client, which got an answer, may make it again as a new write.
- To make that possible, a transaction started inside another joins it. That is a property of the storage layer and does not change the operations.
- Answers are kept until the container's lease ends, and at least an hour.
- A read may be repeated freely.
- **The client** repeats a request that got no answer, with the same ID, with growing pauses up to 10 s, until it is answered, the run is stopped, or the server says `replaced`. A run waits meanwhile: it never goes on unsaved.
- `RunLeases` are for the old design. In the new one the container's epoch is the fence, and a chat has at most one run because the user has one container.
- **Control plane work stays out:** the lists over all users, recovery of runs that were cut off (done by the control plane when it raises the epoch), clearing, export and import.

An operation never goes on after a database error: on PostgreSQL the error ends the transaction, which here is the container's
whole write. It checks under a lock, or says in the query what a conflict does (`on conflict`).

`ContainerData` is declared in `packages/core/src/container/operations.ts`, which both sides import. Its `setup.read` also names the
hosts that git is pointed at, the git credentials a chat may ask for, and the built-in marketplaces that were added once. A `chat` notice carries the chat or null; other
notices carry nothing.

### Settings, keys and sign-ins

Settings, connectors, their sign-ins and features' settings are rows of `user_documents`, one for each thing that changes apart
from the others: a provider's key, a connector, a connector's sign-in, a feature's secret. The control plane reads them into memory
for a call and writes no copy to its disk. A change is made on what the rows hold, under the user's lock, in one transaction, and
writes only what it changed. Nobody is told that a change is saved before it is. A sign-in that is under way is held in memory; its
result is saved the same way.

### Skills and plugins

Kept in the control plane as archives, one for each skill, skill installed from GitHub, installed plugin and marketplace, counted against the user's storage.

- **An archive** is a zip of the folder's files (`ARCHIVE_LIMITS` in `protocol.ts`). A plugin's and a marketplace's also hold
  `pengy-record.json`: the `InstalledRecord` or `MarketplaceRecord` of `plugins/records.ts`. A plugin is named by its folder,
  `<marketplace>__<plugin>`; a marketplace by its name. A marketplace's archive holds `marketplace.json` and may hold `repo/`; where it
  does not, the container fetches the repository again from the record's source before it installs from it.
- **A skill from GitHub** is an archive of its own kind, `githubSkill`, named by its folder, so it never meets a user's skill of the
  same name. Its `pengy-record.json` says where it came from. It is listed, read, switched and removed like the others.
- **The container sends** what it made: `setup.putSkill`, `putGithubSkill`, `putPlugin`, `putMarketplace`, the matching removals, and
  `setBuiltinMarketplaces`. The control plane refuses a link, a path that leaves the folder, a name that is not the record's, or too much.
- **Switched on or off** is the user's: a new plugin starts as its record says, and a later `putPlugin` changes nothing of it.
- **The window** works on the archives in the control plane, with no container: it lists and reads skills, makes one, edits its
  `SKILL.md`, adds one from a zip or a `SKILL.md`, removes and switches them, switches and uninstalls plugins, and adds, refreshes
  and removes marketplaces. A marketplace added there holds its catalog only. Nothing is unpacked to the control plane's disk. Each
  change tells the container with a `setup` notice. What fetches a plugin's or a
  GitHub skill's files (`plugins:inspect` and `install`, `skills:previewGithub` and `installGithub`) runs in the container.
- **A new container** unpacks what `setup.read` lists, and builds the plugin manager's `state.json` from the records.

### What the agent changes outside its projects

Everything a container writes to its own disk, and where it has to go:

| What                                                                     | Kept as                                                                                     |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| Chats, transcripts, checkpoints, documents, comments, uploads            | Rows, by the data operations, as they happen                                                |
| Memory notes and scratchpad notes                                        | Rows (user documents), by `setup.changeDocument`                                            |
| Files in a chat's `outputs/` folder                                      | Rows and blobs (artifacts), when a turn ends                                                |
| Skills, plugins and marketplaces the agent made, installed, removed      | Archives, by `setup.putSkill` and the like                                                  |
| Skills and plugins the agent switched on or off                          | Rows, by `setup.setSkillEnabled`, `setPluginEnabled`                                        |
| Connectors the agent added or removed (never with a key)                 | Rows, by `setup.addConnector`, `removeConnector`                                            |
| Git work of projects, linked worktrees and nested repositories with it   | Saved work (see below)                                                                      |
| Summarised history and oversized tool results (`history/spill`)          | May go: copies of messages that are rows                                                    |
| Snapshots of turns for rewinding files (`history/snapshots`)             | May go: the files themselves are saved work. A rewind after a restart cannot put files back |
| Repository caches of code review, code indexes, tool caches, logs        | May go: made again when needed                                                              |
| Background jobs and their output                                         | May go: they end with the container                                                         |
| Skills installed from GitHub, and where each came from                   | Archives, by `setup.putGithubSkill`                                                         |
| Settings, connectors and marketplace state copied from the control plane | May go: copies                                                                              |
| Anything else in a folder that is no git repository                      | May go, by decision; the person is told in the chat that first writes such a file           |

A container can never change the address of a connector or provider that exists: it has no operation that writes a provider, and
`setup.addConnector` is refused for a name that is taken or still has a sign-in, which would otherwise be sent to the new address.

A change is sent as that change (this field, this note added or removed, this switch) and made on the current row under its lock. No two copies are compared, and applying one twice does nothing more.

## Events and window calls

One WebSocket per container, whose frames the control plane takes one at a time, in the order sent. A frame it cannot read, or one
over 40 MB, ends that connection and nothing else. `packages/core/src/container/placement.ts` says for every core window channel who answers it (`Placement`), and each feature's contract says it for its own methods (`placement`), since the core does not name features; the types fail the build when a channel is missing. [The sorted list](./spike-agent-in-container-calls.md) is where it starts from.

- **`control`:** handled in the control plane, by handlers that hold no agent, no project files and no feature's working half.
- **`live`:** what the container holds is what counts while it runs: a run, its jobs and waiting questions, the queue, what was fetched and not installed, a feature's records in memory. If a container is ready it answers; else the control plane answers from its data as for a chat at rest. Never starts one.
- **`container`:** starts a container if there is none, waits for `ready`, and passes the call on.
- **`split`:** two functions (`ipc/split.ts`). The first runs in the control plane and returns either the answer or plain values; the second gets those, in the container, as the call's one argument. The first must leave a sound state if the second never runs. It may also give a way to finish alone, which the control plane takes when no container is ready: then none is started (a comment that mentions nobody, a rewind that puts no files back). There are four: `comments:add`, `comments:reply`, `threads:rewind`, `threads:rewindPreview`. No feature has one.
- **Desktop** runs both parts one after the other in one process, from the same functions.

The control plane's handlers are made by `createControlHandlers` (`ipc/control.ts`) and each feature's `controlSetup`; the container's by `createWorkingHandlers` (`ipc/working.ts`), which imports nothing of the control plane's.

An answer that is lost is asked for again with the same call ID, so the container remembers the answers of its last calls and does not do them twice.

Events for windows are numbered and kept in the container until the control plane says `received`, up to a limit, after which the oldest streamed text is dropped; a window that missed something attaches again, as today. The control plane passes an event on only to windows of that user, and only on channels that a container may use.

Notices tell the container that a copy it holds is old. It reads again.

A container sends chat changes for all of the user's windows (`senderId` null), from the start of its life: a window attaches once, often while there is no container yet.

## More than one control-plane server

A container is connected to one server; a window may be on any. All of them share the database, the files and `Cluster`.

- A window's call, and its cancel, are passed to the server that holds the container, once that server says the container is ready
  there. A key lent with the call goes along encrypted. So is every notice passed.
- Which chats a container runs is kept with its lease (`container_leases.running_chats`), written before the `status` that told it is
  done with, so a server that has just started knows it too.
- A message being prepared for a chat is a row (`container_submissions`). See "Calls while there is no container".
- Events and `app:openExternal` reach windows on other servers by the server's own event bus.
- A connector's sign-in comes back to a public address, so to any server: the one that took the call announces its `state`, and
  the server the browser reaches passes the address back to it.
- Pending connector OAuth callbacks and provider device-code sign-ins are kept sealed in `oauth_pending_states` so any server can
  finish, poll or cancel a sign-in even if the server that began it restarts.

### Tokens for lent keys

All servers may share one address, as behind a Kubernetes Service, so a container's request can reach any of them. The container
therefore carries what the request needs, and any server can check it (`access-tokens.ts`, `token-access.ts`), with a key derived from
`PENGY_SECRET_KEY`, which all servers share. Lent keys are not stored in PostgreSQL; the container keeps the encrypted token in memory.

- **Lent Desktop key: an encrypted token** (`lentModel.token` of the call frame, then the header `x-pengy-lent-key`). The control plane
  encrypts the key and sends it to the container with the message. The container sends it with each request to that provider's lent
  models; the server that receives it decrypts it, adds the real key and calls the provider. The container never sees the key.
- **Bound to:** the user, chat, container ID and lease number (epoch), plus the provider.
- **No time limit and no renewal.** Every request is checked instead: the container's own credential is valid and matches the token;
  the lease is still the user's current one; the token's chat, or a chat it started, is running. A chat named in the request has to be
  the token's or one it started. A request can overtake the `status` that says its chat runs, so the check waits up to 2 seconds for it.
- **A new container** gets the lent key with the person's next message.
- **Git approvals** are checked in the agent loop (`credential_access`) like every other tool approval, while the control plane's git
  address enforces secret isolation, `allowedHosts`, `pushBranchPrefix` and audit.

### Calls while there is no container

- **A call that no container was sent** is not lost with the container or the server that held it. For as long as a container may take
  to start (2 minutes unless the operator set another time) it waits for the container to connect again or for the next one, and is
  sent once (`delivery.ts`).
- **A call that was sent is never sent to another container**, as it may have been done: it fails. The same container is sent it again
  after a reconnect, and answers from memory if it did it.
- **Preparing a chat** (`chat:prepare`, before `chat:submit`) does no harm when done twice, so it does go to the next container although the
  one before it was sent it. The message itself has not been sent by then.
- **A `live` call** is only for the container that was live. When that one is gone it is answered as for a chat at rest.
- **`chat:submit` and `queue:sendNow`** first ask the container to make the project ready, and the windows are told ("Starting your session…"). While that preparation is under way, consecutive `chat:submit` calls enqueue onto the chat's persisted queue (broadcasting a transient queue delta), and consecutive `queue:sendNow` calls promote the chosen queued item to the front of the queue in order without interrupting startup. Until preparation ends, a stop at any server cancels the row of that message. The server that prepares it looks every second, and once more in the step that ends the preparing, just before the message is sent. A row whose server fell silent for 5 seconds is taken over.
- **No call holds its request for long.** A browser opens only six connections to a server without HTTP/2, so calls that wait would keep
  Stop, and the message itself, from leaving the page. After half a second the server replies that the answer comes later, and sends it to
  that window as the event `rpc:answer` (`late-answers.ts`, on both sides). A window asks for this with `x-pengy-late-answers`; others
  get their answers as before. A window whose event connection is lost takes the calls that wait for such an answer as failed.
- **A window** shows the starting message as a user bubble in the transcript above "Starting your session…" until the container confirms it with a `user` delta. If the request fails or the connection is lost, it shows "Couldn't start your session" with a retry button that re-submits the pending message without sending anything automatically.

## The gateway

`<gateway>/<kind>/<id>/<scheme>/<host>/<path>`: the address says which secret and which target. The methods are `GET`, `HEAD`,
`POST`, `PUT`, `PATCH` and `DELETE`.

- **The target's origin has to be one the secret was saved for:** the provider's own hosts, the address of a custom provider or
  Ollama, the address a feature's provider names (`ModelProvider.origins`), the connector's address, the feature's own rule.
  Otherwise `not_allowed`. A redirect is not followed; it is given back.
- **An internal address is refused** after looking the name up, and the connection goes to the address that was checked. A name
  with any internal address is refused. The operator can allow hosts, or `host:port`, with `PENGY_ALLOWED_INTERNAL_HOSTS`. A server
  set to send its requests through an outgoing proxy (`NODE_USE_ENV_PROXY`) refuses to start the new design: a proxy looks names up
  itself. The same rules hold for the control plane's own requests, such as renewing a sign-in, asking a connector how it signs in,
  and those of a feature's control half, which makes them with `context.fetch`.
- **Headers:** those that carry credentials or name the account that pays are dropped from the request and replaced; cookies are
  dropped both ways. `key` is dropped from a provider's query. The rest pass, except to a managed model.
- Requests and answers are streamed at the reader's pace, and a closed connection on one side closes the other. A service that has
  not begun its answer after 10 minutes is given up; an answer that has begun is not cut.
- **Nothing that was put on a request comes back.** Answers are asked for uncompressed, decoded when they are compressed anyway,
  and what was put on is masked wherever it appears. Of a 401 or 403 only the status and the error's short machine words are passed.
- **Sign-ins are renewed here** with the provider's own code, before they run out and once after a 401, once for all requests that
  wait, on all servers (`renewal_locks`; no transaction is open while the other service is asked). The request is sent again only
  if it was held whole (up to 32 MiB). A connector's sign-in is renewed after a 401. A connector that signs in as this server's
  client (`client_credentials`) gets its token here, held in memory.
- **Usage** is read from the answer here and recorded here, also for an answer that was cut off. The model is the one the request
  names (its path for Google). A streamed chat completion is made to ask for its usage. A request to a model is not sent
  compressed. What the container reports is not used; `usage.record` is not in a container's table.
- **Lent Desktop keys** are used for the provider `desktop-<provider>`, by the token the request brings, and only they are: a stored key never
  takes their place. A key comes with a window's call that can use a model (`WindowCall.lend`) and is given to the container as a
  token it cannot read (see "Tokens for lent keys and git approvals"). `lentModel` of the call frame also names the provider, model
  and variant, so that the chat runs on that model; the container has the `desktop-<provider>` providers built in.
- **Managed models** are authorised here for each request by the check the server makes for itself, take only chat completions
  and responses under their base address, only the headers `content-type`, `accept` and `user-agent` of the request, and give
  only the status of an error. The authorizer is asked about the user without a session's claims.

A container cannot know which models the operator configured: `ContainerSetup.providers` names each with its label, its base address
and its models' two names (`managed`). The control plane lists them into a user's settings when those are read, asking who may
use which, and refuses a key or a sign-in for them.

In the container each provider's `fetch` rewrites addresses with `gatewayUrl`, and Google, which does not take a `fetch`, is given such an address as its base and the chat's headers for each request.

## Git

The container's git is configured, through the environment, so that `https://<host>/`, `git@<host>:` and `ssh://git@<host>/` of every host the control plane serves become `<git>/<host>/`. The bearer credential is sent only there.

The control plane allows only git's own requests (`info/refs`, `git-upload-pack`, `git-receive-pack`, LFS batch, locks, and the
objects and verify addresses a host keeps on itself), looks into a push for the refs it changes before passing it on, and keeps
today's rules: allowed hosts, push prefix, approval, audit. A refused push is answered in git's own format, with the reason, so
that git shows it; a compressed push cannot be checked and is refused where pushes are checked. A redirect, and a large file's
address in a batch answer, that are on the host itself are pointed back at `<git>/<host>/`, without the authorisation the host put
in the answer. Storage elsewhere is reached directly. The credential is masked in every answer.

A credential the person is asked about is used when the request brings the person's approval for a running chat. One they need not be asked about (auto-approved, or a server that asks for none) is used whenever the container asks: a project is cloned before its chat runs and saved after it ended. A private project therefore needs such a credential to be cloned. **Approvals are given only
by a window call.** `setup.read` names the credentials without their secrets (`gitCredentials`), and the container's
`credential_access` asks the person each time one is marked `isAsked`; allowing does nothing in the container. The control plane
notes the question as it passes to the window (and shows it without a description of the container's), and when `agent:resume`
approves it, signs the approval itself and sends it along with that call. Two different questions of one chat before an answer approve
nothing, nor does an answer that reaches another container than the one that asked.

`gh` is configured to use a local socket (`http_unix_socket`); a relay in the container passes its requests to `<gateway>/git-account/<host>/`.

## Saved work

As in the design: a bundle and the changed files, per repository, without touching the person's index. The container uploads the parts, then `savedWork.commit` makes them the current ones in one step, so a container that dies while saving leaves the last good copy. It saves after each run that changed something and before it stops. When a chat first uses a project, it clones and restores; the chat's first message waits for that, and the window is told.

Clone and restore are one step. Both happen beside the project's folder, which gets the result only when all of it is there; a failure leaves nothing that could be taken for a whole copy, and the next use does it all again.

**Saved work is never replaced or cleared blindly.** Its version is the name of its files part. `savedWork.commit` names the version it replaces (null for none) and `savedWork.clear` the version it drops; the control plane refuses any other. A container names only versions it restored whole or saved itself. A folder that holds a repository the container did not build from what is kept (a disk that outlived its container) is moved aside, and the person is told where.

Every repository in the project's folder is saved, however deep, submodules among them; `node_modules` is not searched. A repository's linked worktrees are saved with it and made again at the same place, so **the container's home, workspace root and data folder are the same paths in every container of a user** (the image and the provisioner see to it). A bare repository, and a worktree of a repository outside the project, are not saved, and the person is told.

A save that fails is told in the chat (a `notice` in the transcript) and tried again with growing pauses, up to five minutes, not only after the next run.

The project's clone address is kept on the project (`remote_url`, `ProjectInfo.remoteUrl`), without a password in it. It is set:

- **In a window**, where a folder would be named: `projects:create` and `projects:update` in the control plane take a repository's address there and keep it as the address. A folder of this server is refused, and a code project needs no folder.
- **By saved work**: `savedWork.commit` of the folder `.` records the address of its repository when none is kept.
- **By a container**, after the first push of a project that had none: `projects.recordRemoteUrl(projectId, remoteUrl)`, which changes nothing when an address is kept.

## Downloads and pages

Project files are only in the container, so `GET /api/files/download` is answered by reading the file from it, in parts of 4 MB: the server makes the call `files:part` (path, chat, offset) itself. It is in no placement, so no window can make it. A part says the whole file's size and time of change; a download whose file changes under it is cut off.

The pages of features (`GET /frames/*`) show what is kept, not project files. The control plane serves them: a feature's `controlPages` serves them on `context.frames`.

## Port tunnels

Desktop clients can reach a dev server running inside a user's container over loopback (`127.0.0.1`) without opening any inbound port on the container:

- Desktop opens one binary WebSocket per accepted local TCP connection to `GET /api/tunnels/<threadId>/<port>` with its Bearer token.
- The control plane checks that the user has a live container (never cold-starts one), parks the client socket under a single-use random `tunnelId` (10 s timeout, per-user cap), and sends `{ type: 'tunnel', id, threadId, port, serverUrl? }` on the container's control socket (or via `Cluster` to the replica holding the container, passing this replica's `PENGY_PEER_URL`).
- The container verifies `jobs.listeningPorts(threadId).has(port)`, connects to `127.0.0.1:<port>` (or `::1`), opens an outbound WebSocket to `<serverUrl>/api/container/tunnel/<id>` with its container credential, and pipes raw bytes bidirectionally.
- The control plane verifies `(ownerId, containerId, epoch)` on `/api/container/tunnel/<id>` before bridging the two WebSockets.

## Client device bridge

When the user's Desktop app has opted in to bridge local capabilities to a cloud, Desktop maintains an authenticated WebSocket to `GET /api/client-bridge?clientId=<id>` and sends `{ type: 'register', capabilities, threadCapabilities }`.

- `setup.read` includes the current `clientBridge` snapshot, and changes arrive as `{ type: 'notice', topic: 'client', payload }`.
- A container feature calls `context.clientBridge.call(feature, method, threadId, args, signal)`, which sends `{ type: 'clientCall', id, feature, method, threadId, args }` (and `{ type: 'clientCancel', id }` on abort) over the container event socket and receives `{ type: 'clientAnswer', id, isOk, value | error }`.
- `ClientBridgeBroker` routes to the Desktop `clientId` that last submitted or resumed `threadId` (falling back to the most recently active Desktop), relays across `Cluster` peers in multi-replica deployments, and enforces per-user socket (8), in-flight call (16), frame size (16 MB), and timeout (120 s) limits. Desktop enforces all local opt-in and safety checks itself.

## Stopping

The control plane decides. It knows what people do in windows, and `status` tells it what runs. After 30 minutes (configurable) with no run, job, timer or action of the person it sends `stop`. The container finishes, saves and exits; calls that arrive meanwhile wait and get a new one. Its lease ends when it hangs up, or at the deadline. A window's call that is not answered within 10 minutes is cancelled.

- A server that shuts down or restarts sends no `stop`. Its containers go on, connect again to the same address and repeat what was not confirmed.
- `replaced`: exits at once and saves nothing, as its epoch is over.
- `upgrade`: busy ones have until the deadline, then stop at the last saved step.
- The credential ends with the container. A container that cannot reach the control plane exits after `orphanExitMs` when nothing runs.
- If the container is gone without a word, the control plane ends its lease after 30 s, tells windows that running turns were cut off, and starts a new one only for a new call.

## What each side tests against

- **Control plane:** a hostile client written from this page. Another user's IDs in every operation, an old epoch, a write repeated and repeated with other content, malformed and oversized messages, a changed target, internal addresses by name, number and IPv6 form, calls that only a window may make. For the gateway and the git address: no request reaches a target the secret was not saved for, whatever its path, encoding, headers, redirect, port, letter case, trailing dot or user part; no secret or part of one is in an answer, an error or a log line; one user's secret is never used for another.
- **Container:** the in-process stand-in `tests/support/container-control.ts`, made of the real dispatcher and data, which can drop connections, lose answers and refuse.
