# Design spike: one container per user, with the agent loop inside

Status: **decided, nothing built.** The decisions were taken on 2026-12-29 and are listed at the end. "Follows from this" marks what the author derived from them. "Not verified" lists what was not tried.

## The design in short

On a server, **the control plane owns everything that must last, and a container does the work.**

- Each user gets one container. The agent loop, its tools and the user's files are in it, as on Desktop.
- The control plane signs people in, keeps all data in Postgres and blob storage, holds all secrets, and starts and stops containers.
- A container is disposable. It can be killed at any moment without losing a completed step.
- The container reaches its data and secrets only through the control plane, and only those of its own user.
- `solo` and `team` go. Docker is the smallest server setup.

Desktop keeps working as it does, on local SQLite, with no control plane.

## Why change

Today the loop of every user runs in the shared server, and only commands and file work go to the user's computer (decision 1 of [stage-3-roles-and-topology.md](./stage-3-roles-and-topology.md)). Everything in that process has to keep users apart by itself, and each new feature has to get it right. With several servers, skills, plugins and settings also need a shared disk.

With a container per user, the operating system separates the loops. What stays shared is one well-defined place, the control plane's data, with owner checks and row security behind it.

What we give up: the Stage 3 decision kept every credential and the database away from the machine that runs the user's commands. They stay away here too, but the loop's own access token now sits next to the user's shell. So the rule is: **the token can do nothing beyond that one user's data and services.**

## What runs where

| Control plane (shared, trusted)                                | Container (one user, not trusted)                  |
| -------------------------------------------------------------- | -------------------------------------------------- |
| Sign-in, sessions, serving the web app                         | Agent loop, prompts, runs, subagents               |
| **Data:** history, documents, comments, settings, feature data | Tools, shell, files, search, git, language servers |
| **Secrets:** model keys, connector tokens, git credentials     | The working part of every feature                  |
| **Gateway:** outgoing calls that need a secret                 | Skills, plugins and command connectors             |
| **Fleet:** starting, stopping and finding containers           | Project files, on a disk that goes when it stops   |
| Limits, usage, audit, approvals                                |                                                    |
| Live events between windows and containers                     |                                                    |

The container opens one connection to the control plane and listens on no port.

## Data

### One interface, two implementations

The loop and the features save and read through typed operations, such as "add these messages" or "save this checkpoint". They never see a database.

- **Desktop:** the operations run in the same process, on local SQLite.
- **Container:** the operations are calls to the control plane, which runs them on Postgres.

The same test suite runs against both. This is the largest piece of work: about 380 query sites in 39 files sit behind these operations afterwards.

Rules for the calls from a container:

- **The owner comes from the connection**, never from the message. Owner checks and Postgres row security stay behind it.
- **Every operation is checked for shape and size.** There is no way to send SQL.
- **Every write carries the container's lease number**, so a container that was replaced cannot write any more.
- **Every write carries an ID**, so repeating it after a lost connection has no second effect.
- **Large content goes to blob storage** through the control plane, and counts against the user's limit.
- **The interface has a version**, and the control plane understands the previous one.

### When a step counts as done

A step is saved before the next one starts, and always before a tool with an effect runs. Text being streamed is passed on live and saved when its message is complete, so a crash can lose a half-written message but never a completed step.

If the control plane cannot be reached, the run waits and tries again. It does not go on unsaved.

### Features are split in two

A feature that stores data has two halves, both ours and both in the same package:

- **The data half** holds its tables, its operations and whatever people do to the data from a window. On a server it runs in the control plane.
- **The working half** holds its tools and everything that touches files, programs or models. On a server it runs in the container.

On Desktop both run in one process. A feature that stores nothing has no data half. **Plugins never run in the control plane**: what a user installs stays in the user's container.

Follows from this: each of the server's 273 window calls has to be sorted into data, secrets or container. Reading a chat, editing a document or changing a setting is answered by the control plane, with no container running. Sending a message or opening a project file needs one.

### Settings, skills and plugins

Settings, connector definitions and the plugin list are rows; skills and plugins are packed archives in blob storage. At start the container fetches both. A change made in the window goes to the control plane, which tells the container; a change made by the agent goes the same way as any other data operation. There is one place that holds the truth, so nothing is merged.

Built-in skills come with the image.

## Project files

A container's disk is thrown away when it stops. What lasts:

1. Work that is committed and pushed.
2. Artifacts, uploads and the `outputs/` folder, as today.
3. Storage the operator attaches (`locations`, `backing`), as today.
4. **Saved work:** for each git project with uncommitted or unpushed work, a copy in blob storage.

**How saved work works.** The container packs the unpushed commits, the uncommitted changes and the new files git does not ignore. It does this at the end of each run and before it stops, so a crash loses at most the current run's file changes. When the project is next opened, the container clones the repository again and puts the copy back. If that does not apply cleanly, it is put on a branch of its own and the person is told. It counts against the user's limit.

Follows from this:

- **Ignored files are lost**, such as `.env` and `node_modules`. The person has to be told this where projects are made.
- **Folders without git are lost** except for `outputs/`. The window should offer to make such a folder a repository.
- **A project must remember where it is cloned from.**
- The first message after a stop also waits for the clone. For a large repository that will take longer than starting the container.

## Secrets and the gateway

The container never receives a stored secret. It sends the call to the gateway, by name ("this model provider", "this connector"), and the gateway adds the secret and forwards it.

| Secret                                 | How it is used                                                                              |
| -------------------------------------- | ------------------------------------------------------------------------------------------- |
| Model keys, sign-ins, managed models   | The provider sends its calls to the gateway, which also refreshes sign-ins and counts usage |
| Keys lent by Desktop                   | In memory in the server that holds the container's connection, for the turn only            |
| Connector (MCP) tokens                 | The sign-in happens in the control plane; calls go through the gateway                      |
| Web search, GitHub and GitLab accounts | Through the gateway                                                                         |
| Git credentials                        | Through a git address on the control plane, below                                           |
| Secrets a command connector needs      | Must be inside the container to work. The person is told the agent can read them            |

- **A secret is tied to its address when the person enters it**, so the agent cannot have a key sent somewhere else.
- **Secrets, addresses and approvals are changed only from a window**, straight to the control plane.
- **The gateway refuses internal addresses** unless the operator allows them, because users choose the address of custom providers and connectors.
- **Usage is counted at the gateway**, since numbers from a container cannot be trusted for limits.

### Git

Git in the container is set to send addresses such as `https://github.com/…` and `git@github.com:…` to the control plane, using git's own `insteadOf` setting. The control plane checks the request, adds the credential and forwards it. The push prefix, allowed hosts and audit stay. Today's intercepting proxy and its certificate go.

Follows from this:

- **`gh` and `glab` do not work with the person's account**, since they do not follow git's setting. The agent uses the code review tools instead, which go through the gateway. Phase 0 checks whether these tools can be pointed at the gateway.
- **Approval per chat is only a guide.** The control plane cannot tell which chat inside a container made a request, because the agent could name another one. The firm limit is: a credential works for a user's container once one of that user's running chats is allowed to use it.

## What the agent can and cannot do

"Full access" means everything an ordinary user can do in the container. It is not root. The loop's code is in the image, owned by root.

**Measured** in Docker, without extra privileges, with the agent running as the same user as the loop. The code was mounted read-only for this test:

| The agent tries to                               | Result    |
| ------------------------------------------------ | --------- |
| Change the loop's code, or remount it writable   | Refused   |
| Read the loop's environment, including its token | **Works** |
| Open the loop's memory                           | **Works** |
| Attach a debugger to the running loop            | **Works** |
| Copy the code and change the copy                | **Works** |

So read-only code prevents accidents and makes every start clean, but it is not a security boundary. **Whatever the loop may ask of the control plane, the agent may ask too.** Hence:

- The token is good for one user, one container and a short list of calls: data, blobs, gateway. It cannot use the window's calls.
- Questions inside the container, such as "may I run this command", guard against mistakes. Approvals that must hold are checked in the control plane.
- An agent misled by hostile text can still use what its user has: spend the model budget, call connected services, change the user's data, send files out. Limits, git rules and an operator's network list reduce this; a container does not remove it.
- The web app always comes from the control plane.

**Network.** Containers reach the internet, and an operator can limit that to a list. They never reach internal addresses, the database, blob storage, the cloud's metadata address or each other. Kubernetes needs a network policy and a plugin that enforces it. Docker needs a network per user, because containers on one network can reach each other; blocking internal addresses there needs firewall rules on the host, which Phase 0 has to settle.

**Isolation strength.** Ordinary containers share the host's kernel. The Kubernetes provisioner needs a setting for a stronger runtime, such as gVisor or Kata, for operators with untrusted users.

## Starting and stopping

**Start.** The first action that needs a container starts one: the control plane takes the user's lease, the provisioner starts the image, the container joins with a one-use token, fetches settings, skills and plugins, and is ready. The project is cloned when a chat first uses it.

**Measured** with today's server build in Docker 29, image already present, new user, five starts: ready in **1.0 to 1.3 s**, with about **160 MB** of memory when idle. The new container opens no database, so this is a guide and not a promise.

**Idle.** It stops after 30 minutes (configurable) with no run, no background job, no waiting timer and no action from the person. An open window does not keep it running, and old chats can still be read.

**Crash.** The turn shows as cut off, with the existing "Resume where Pengy left off" button. It does not resume by itself, because a tool may already have had its effect.

**Two at once.** The lease has a number that goes up each time it is taken. A container with an old number is refused everywhere and exits.

**Upgrades.** Idle containers are replaced at once. Busy ones finish their run, up to a deadline, and are then cut off at their last saved step.

## Several control-plane servers

Any server can answer data calls, since Postgres holds the truth. A container is connected to one server; the database records which. The others pass it messages for that container and receive its live events, through the existing `Cluster`.

All traffic of a container goes to the server that holds its connection, so a key lent by Desktop is where it is needed. If that server restarts, the container connects to another and repeats what was not confirmed. A model call that was under way fails and is tried again; a lent key has to be sent again by Desktop.

## Deployments

| Today          | Afterwards                                                          |
| -------------- | ------------------------------------------------------------------- |
| Desktop        | Unchanged for people; the inside changes to the new data interface  |
| `solo`, `team` | Removed                                                             |
| `docker`       | The smallest server: control plane, Postgres and a Docker engine    |
| `kubernetes`   | For larger installations                                            |
| `process`      | Development and tests only                                          |
| MySQL, SQLite  | No longer supported on a server. Postgres only                      |
| `--join`       | Removed. Whoever wants the agent on their own computer uses Desktop |

Access to a Docker engine amounts to root on the host. The setup keeps the restricted socket proxy in front of it.

**Existing servers start fresh.** A new version that finds data of the old design refuses to start, says so, and asks for an empty database. It never deletes anything. Going back means starting the old version on the old database.

## What happens to today's code

| Kept                                                            | Removed                                                                                             |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Sign-in, sessions, pairing, managed models, audit               | Sending each command and file read to a remote computer (`workspace/remote/client.ts`, `server.ts`) |
| Provisioners, one-use join tokens, locations                    | `provision_compute`, "no computer attached", people's own computers                                 |
| Socket, reconnect and keep-alive code of the channel            | The intercepting git proxy and its certificate                                                      |
| Git credentials, push rules and their audit                     | Running several users' loops in one process                                                         |
| Owner checks, row security, blob limits                         | `isHere`, `folder-access`, refusal of command connectors                                            |
| `RunLeases`, moved from chats to containers                     | MySQL, and SQLite on a server                                                                       |
| Unsaved-work check, `outputs/`, the note about a fresh computer | The `solo` and `team` presets                                                                       |

The paused work on settings, skills and plugins (`edbe3fa`) was reverted. Its tables and packed archives come back in Phase 2; its merging and folder hiding do not.

The security fixes in `909a7d6` stay until the shared loop is gone. They protect what is deployed now.

## Plan

The current server keeps working until Phase 5.

**Phase 0: answer the open questions**, with code that is thrown away.

- What does saving each step over the network add to a turn? It should not be noticeable next to the model call.
- Does a streamed answer feel the same through the gateway, and can every provider and connector use it? Google's chat calls, for one, do not take the injected `fetch` today.
- Does git work through the control-plane address, large files and submodules included? Can `gh` be used?
- How long from click to first answer on Docker and on a small Kubernetes cluster, clone included?
- Can Docker containers be kept from internal addresses without asking operators for host firewall rules?
- The list of window calls, sorted into data, secrets and container. Any call that is two of these has to be split.

**Phase 1: the data interface, on Desktop.** Move the core stores, then each feature, behind typed operations. Nothing changes for people, and a test forbids database access from the loop. This is the longest phase and is useful on its own.

**Phase 2: the control plane.** Data operations on Postgres, settings and archives, the gateway, git, approvals, container leases. Tested with a hostile client: another user's data, an old lease number, repeated and malformed calls, a changed address, an internal address.

**Phase 3: the container.** The boot path, saved work, idle stop, version check.

**Phase 4: running it.** Provisioners, networks, events between servers, progress in the window. End-to-end tests in CI on a real Docker engine and a kind cluster, with containers and control-plane servers killed in the middle of a turn.

**Phase 5: switch.** Remove everything in the "Removed" column. Rewrite the Helm chart and the guides.

## Decisions

| #   | Question                            | Decision                                                                      |
| --- | ----------------------------------- | ----------------------------------------------------------------------------- |
| 1   | Where history and feature data live | Postgres, through the control plane; the same interface on SQLite for Desktop |
| 2   | People's own computers on a server  | No, never                                                                     |
| 3   | What a container covers             | One user                                                                      |
| 4   | Project files after a stop          | Discarded                                                                     |
| 5   | Unsaved git work                    | A copy is saved, then the container stops                                     |
| 6   | Storage the operator attaches       | Stays                                                                         |
| 7   | The agent's user                    | An ordinary user, not root                                                    |
| 8   | Network                             | Internet, which the operator can limit                                        |
| 9   | The loop's code                     | In the image. Operators who need more tools build on it                       |
| 10  | Git credentials                     | A git address on the control plane                                            |
| 11  | Upgrades during a run               | The run finishes, with a deadline                                             |
| 12  | Data of existing servers            | Not moved                                                                     |
| 13  | A database of the old design        | The new version refuses to start and explains                                 |
| 14  | Databases on a server               | Postgres only                                                                 |
| 15  | An open window                      | Does not keep a container running; it stops after 30 minutes                  |
| 16  | The paused work                     | Reverted; its parts are reused                                                |

## Not verified

- Everything listed under Phase 0.
- Kubernetes. Only Docker was run, on one machine.
- Saving and restoring unsaved work.
- Memory in use during a run.
- The code was read where it touches this design, not in full. The query count comes from a text search.
