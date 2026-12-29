# Contract between the control plane and a user's container

Status: **the agreement Phases 2 and 3 of [the design](./spike-agent-in-container.md) are built against.** Both sides import `packages/core/src/container/protocol.ts`. When code shows a rule here to be wrong, change this page and that file first.

## Switching it on

The new design is off unless `PENGY_AGENT_IN_CONTAINER=1`. Without it a server behaves exactly as before. With it, the server needs Postgres and a provisioner and says so at start if one is missing. No code path of the old design is changed in what it does.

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

`ContainerData` is declared in `packages/core/src/container/operations.ts`, which both sides import. Its `setup.read` also names the
hosts that git is pointed at, and the built-in marketplaces that were added once. A `chat` notice carries the chat or null; other
notices carry nothing.

### Skills and plugins

Kept in the control plane as archives, one for each skill, installed plugin and marketplace, counted against the user's storage.

- **An archive** is a zip of the folder's files (`ARCHIVE_LIMITS` in `protocol.ts`). A plugin's and a marketplace's also hold
  `pengy-record.json`: the `InstalledRecord` or `MarketplaceRecord` of `plugins/records.ts`. A plugin is named by its folder,
  `<marketplace>__<plugin>`; a marketplace by its name. A marketplace's archive holds `marketplace.json` and may hold `repo/`; where it
  does not, the container fetches the repository again from the record's source before it installs from it.
- **The container sends** what it made: `setup.putSkill`, `putPlugin`, `putMarketplace`, the matching removals, and
  `setBuiltinMarketplaces`. The control plane refuses a link, a path that leaves the folder, a name that is not the record's, or too much.
- **Switched on or off** is the user's: a new plugin starts as its record says, and a later `putPlugin` changes nothing of it.
- **The window** works on the archives in the control plane, with no container: it lists and reads skills, makes one, edits its
  `SKILL.md`, adds one from a zip or a `SKILL.md`, removes and switches them, switches and uninstalls plugins, and adds, refreshes
  and removes marketplaces. A marketplace added there holds its catalog only. Nothing is unpacked to the control plane's disk. Each
  change tells the container with an `extensions` notice (a switched skill is a setting, so `settings`). What fetches a plugin's or a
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
| Where GitHub skills came from (`github-sources.json`)                    | May go: the skill itself is kept                                                            |
| Settings, connectors and marketplace state copied from the control plane | May go: copies                                                                              |
| Anything else in a folder that is no git repository                      | May go, by decision; the person is told in the chat that first writes such a file           |

A change is sent as that change (this field, this note added or removed, this switch) and made on the current row under its lock. No two copies are compared, and applying one twice does nothing more.

## Events and window calls

One WebSocket per container. `packages/core/src/container/placement.ts` says for every core window channel who answers it (`Placement`), and each feature's contract says it for its own methods (`placement`), since the core does not name features; the types fail the build when a channel is missing. [The sorted list](./spike-agent-in-container-calls.md) is where it starts from.

- **`data`, `secret`:** handled in the control plane, by handlers that hold no agent, no project files and no feature's working half.
- **`live`:** what the container holds is what counts while it runs: a run, its jobs and waiting questions, the queue, what was fetched and not installed, a feature's records in memory. If a container is ready it answers; else the control plane answers from its data as for a chat at rest. Never starts one.
- **`container`:** starts a container if there is none, waits for `ready`, and passes the call on.
- **`split`:** two functions (`ipc/split.ts`). The first runs in the control plane and returns either the answer or plain values; the second gets those, in the container, as the call's one argument. The first must leave a sound state if the second never runs. It may also give a way to finish alone, which the control plane takes when no container is ready: then none is started (a comment that mentions nobody, a rewind that puts no files back). There are four: `comments:add`, `comments:reply`, `threads:rewind`, `threads:rewindPreview`. No feature has one.
- **Desktop** runs both parts one after the other in one process, from the same functions.

The control plane's handlers are made by `createControlHandlers` (`ipc/control.ts`) and each feature's `controlSetup`; the container's by `createWorkingHandlers` (`ipc/working.ts`), which imports nothing of the control plane's.

An answer that is lost is asked for again with the same call ID, so the container remembers the answers of its last calls and does not do them twice.

Events for windows are numbered and kept in the container until the control plane says `received`, up to a limit, after which the oldest streamed text is dropped; a window that missed something attaches again, as today. The control plane passes an event on only to windows of that user, and only on channels that a container may use.

Notices tell the container that a copy it holds is old. It reads again.

## The gateway

`<gateway>/<kind>/<id>/<scheme>/<host>/<path>`: the address says which secret and which target.

- **The target's origin has to be one the secret was saved for:** the provider's own hosts, the address of a custom provider, the connector's address. Otherwise `not_allowed`. A redirect is not followed; it is given back.
- **An internal address is refused** after looking the name up, and the connection goes to the address that was checked. The operator can allow addresses (`PENGY_ALLOWED_INTERNAL_HOSTS`), such as an Ollama server's.
- **Headers:** those that carry credentials are dropped from the request and replaced; cookies are dropped both ways. The rest pass.
- Requests and answers are streamed, and a closed connection on one side closes the other.
- **Sign-ins are refreshed here**, once for several requests at a time.
- **Usage** is read from the answer here and recorded here. What the container reports is not used for limits. `usage.record` is not in a container's table.
- **Lent Desktop keys** are used by the chat header, for the turn they were lent for, from memory.
- **Managed models** go the same way; whether a person may use one is checked here, for each request.

In the container each provider's `fetch` rewrites addresses with `gatewayUrl`, and Google, which does not take a `fetch`, is given such an address as its base.

## Git

The container's git is configured, through the environment, so that `https://<host>/`, `git@<host>:` and `ssh://git@<host>/` of every host the control plane serves become `<git>/<host>/`. The bearer credential is sent only there.

The control plane allows only git's own requests (`info/refs`, `git-upload-pack`, `git-receive-pack`, LFS batch and locks), looks into a push for the refs it changes before passing it on, and keeps today's rules: allowed hosts, push prefix, approval, audit. A refused push is answered in git's own format, with the reason, so that git shows it.

A credential is used for a user's container when one of that user's running chats is allowed to use it. Approvals are given only by a window call.

The container's `credential_access` tool asks with `git.credentials` (hosts and labels, no secret) and `git.isAllowed`, and shows the card. No operation grants anything: the control plane sees the card it passes on to the windows and the `agent:resume` that answers it, and allows the chat the credential for the host the card named. The card is shown without a description, and two different questions before an answer approve neither. After a restart of the server it has seen no card, `git.isAllowed` says no and the next call asks again.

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

## Stopping

The control plane decides. It knows what people do in windows, and `status` tells it what runs. After 30 minutes (configurable) with no run, job, timer or action of the person it sends `stop`. The container finishes, saves and exits; calls that arrive meanwhile wait and get a new one. Its lease ends when it hangs up, or at the deadline. A window's call that is not answered within 10 minutes is cancelled.

- `replaced`: exits at once and saves nothing, as its epoch is over.
- `upgrade`: busy ones have until the deadline, then stop at the last saved step.
- The credential ends with the container. A container that cannot reach the control plane exits after `orphanExitMs` when nothing runs.
- If the container is gone without a word, the control plane ends its lease after 30 s, tells windows that running turns were cut off, and starts a new one only for a new call.

## What each side tests against

- **Control plane:** a hostile client written from this page. Another user's IDs in every operation, an old epoch, a write repeated and repeated with other content, malformed and oversized messages, a changed target, internal addresses by name, number and IPv6 form, calls that only a window may make.
- **Container:** the in-process stand-in `tests/support/container-control.ts`, made of the real dispatcher and data, which can drop connections, lose answers and refuse.
