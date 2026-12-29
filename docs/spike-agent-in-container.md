# Design spike: one container per user, with the agent loop inside

Status: **Phase 0 is done** (see its results below) **and Phase 1 is built except for splitting the handlers that both read data and do work** (see the plan). The decisions were taken on 2026-12-29 and are listed at the end. "Follows from this" marks what the author derived from them. "Not verified" lists what was not tried.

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

Two things have to change from today for this:

- **LangGraph must be told to wait.** By default, and in our code today, it starts the next step while the last one is still being saved (`durability: 'async'`). The runs need `durability: 'sync'`.
- **A checkpoint is sent as its new messages only.** Today each one holds the whole conversation again. Messages become rows of their own, and a checkpoint lists which ones it holds.

A container loads a chat's checkpoint when the chat is opened. Today the server reads every checkpoint of every user into memory when it starts (`DatabaseSaver.hydrate`); that goes.

### Features are split in two

A feature that stores data has two halves, both ours and both in the same package:

- **The data half** holds its tables, its operations and whatever people do to the data from a window. On a server it runs in the control plane.
- **The working half** holds its tools and everything that touches files, programs or models. On a server it runs in the container.

On Desktop both run in one process. A feature that stores nothing has no data half. **Plugins never run in the control plane**: what a user installs stays in the user's container.

Each of the server's 273 window calls was sorted by who answers it ([full list](./spike-agent-in-container-calls.md)):

| Answered by                      | Calls | Examples                                                              |
| -------------------------------- | ----- | --------------------------------------------------------------------- |
| Control plane, from its data     | 109   | Reading a chat, editing a document, changing a setting                |
| Control plane, with a secret     | 38    | Adding a key, signing in to a connector, commenting on a pull request |
| Container                        | 59    | Sending to the agent, project files, git state, background jobs       |
| Both, so they have to be split   | 28    | Deleting or rewinding a chat, asking the agent in a comment, Huddle   |
| Desktop only, or no longer there | 39    | Native file dialogs, moving windows, joining a computer               |

So more than half of what a window does needs no running container.

### Settings, skills and plugins

Settings, connector definitions and the plugin list are rows; skills and plugins are packed archives in blob storage. At start the container fetches both. A change made in the window goes to the control plane, which tells the container; a change made by the agent goes the same way as any other data operation. There is one place that holds the truth, so nothing is merged.

Built-in skills come with the image.

## Project files

A container's disk is thrown away when it stops. What lasts:

1. Work that is committed and pushed.
2. Artifacts, uploads and the `outputs/` folder, as today.
3. Storage the operator attaches (`locations`, `backing`), as today.
4. **Saved work:** for each git project with uncommitted or unpushed work, a copy in blob storage.

**How saved work works.** The container saves at the end of each run and before it stops, so a crash loses at most the current run's file changes. The copy has two parts:

- **A git bundle** with the unpushed commits of every branch, the stash, what is staged, and what is in the folder. New files are included, ignored ones are not. Making it does not touch the person's own index.
- **The full content of each changed file**, as a fallback.

When the project is next opened, the container clones the repository and puts the bundle back: same branches, same staged and unstaged changes. If the remote's history was rewritten meanwhile, the bundle cannot be applied. Then the changed files go on a branch of their own and the person is told. The copy counts against the user's limit.

Two cases differ. After a stop in the middle of a merge, the files come back with their conflict marks, but git no longer knows that a merge was under way. A repository inside a project is saved as a project of its own.

Follows from this:

- **Ignored files are lost**, such as `.env` and `node_modules`. The person has to be told this where projects are made.
- **Folders without git are lost** except for `outputs/`. The window should offer to make such a folder a repository.
- **A project must remember where it is cloned from.**
- The first message after a stop also waits for the clone. This project (2,116 files) took 1.1 s; a large repository can take far longer than starting the container.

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

- **`gh` works too**, without intercepting anything. It has a setting to send its requests to a local socket (`http_unix_socket`). A small relay in the container passes them on to the gateway, which adds the account's token. `glab` was not tried.
- **Large files (LFS)** are sent straight to the storage address the host hands out, which needs no credential from us. An operator who limits the network has to allow that address.
- **Our own code must read a remote's address from the git configuration**, not with `git remote get-url`, which shows the control-plane address. Two places do so today: `folder-actions.ts` and code review's `git-provider.ts`.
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

**Network.** A container has no direct way out. It reaches two things: the control plane, and a small **outgoing proxy** that is part of the deployment. The proxy passes connections on to the internet, refuses every internal address (after looking the name up, so a public name for an internal address does not help), and applies the operator's list of allowed sites.

- **Docker:** each user has a network of their own, created as `--internal` and with `gateway_mode_ipv4=isolated`. Both are needed: with `--internal` alone, the container still reached services on the host. No firewall rules on the host are needed.
- **Kubernetes:** one network policy that allows only the control plane and the proxy, with a network plugin that enforces it.

The proxy address is given in the usual variables, plus `NODE_USE_ENV_PROXY=1`, which Node's own `fetch` needs. A program that ignores these has no network, and neither does SSH, other than for git, which is redirected.

**Isolation strength.** Ordinary containers share the host's kernel. The Kubernetes provisioner needs a setting for a stronger runtime, such as gVisor or Kata, for operators with untrusted users.

## Starting and stopping

**Start.** The first action that needs a container starts one: the control plane takes the user's lease, the provisioner starts the image, the container joins with a one-use token, fetches settings, skills and plugins, and is ready. The project is cloned when a chat first uses it.

**Measured** with today's server build in Docker 29, image already present, new user, five starts: ready in **1.0 to 1.3 s**, with about **160 MB** of memory when idle. On Kubernetes (k3s, same machine) it was 1.6 to 1.8 s. The new container opens no database, so this is a guide and not a promise.

**Idle.** It stops after 30 minutes (configurable) with no run, no background job, no waiting timer and no action from the person. An open window does not keep it running, and old chats can still be read.

**Crash.** The turn shows as cut off, with the existing "Resume where Pengy left off" button. It does not resume by itself, because a tool may already have had its effect.

**Two at once.** The lease has a number that goes up each time it is taken. A container with an old number is refused everywhere and exits.

**Upgrades.** Idle containers are replaced at once. Busy ones finish their run, up to a deadline, and are then cut off at their last saved step.

## Several control-plane servers

Any server can answer data calls, since Postgres holds the truth. A container is connected to one server; the database records which. The others pass it messages for that container and receive its live events, through the existing `Cluster`.

All of a container's calls go to one server: it is told that server's own address when it joins, and uses it for data, gateway and events. So there is no need to squeeze everything through one connection. That is the server that holds the container's event connection, so a key lent by Desktop is where it is needed. If that server restarts, the container connects to another and repeats what was not confirmed. A model call that was under way fails and is tried again; a lent key has to be sent again by Desktop.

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

**Phase 0: answer the open questions.** Done, see below.

**Phase 1: the data interface, on Desktop.** Move the core stores, then each feature, behind typed operations. Nothing changes for people, and a test forbids database access from the loop. This is the longest phase and is useful on its own.

Built: the loop and every feature reach kept data through typed operations (`packages/core/src/data/`, `packages/features/src/<id>/data/`), a dispatcher and a loopback client; a rule test forbids the database elsewhere outside the control plane; the whole test suite passes through the loopback client.

Not done in Phase 1: the window handlers under "Both" in [the calls document](./spike-agent-in-container-calls.md) are not yet split into a data part and a working part, except where an operation now carries the data part (code review's opening of a review and private question, a chat's fork, rewind and delete).

Phase 2 has to add: the network transport and authentication of the dispatcher, with the owner taken from the connection; deduplication of writes by their write ID; checking the lease a request carries; one dispatcher over the core's table and every feature's; the chat change notices over the network; and the split of the handlers above.

**Phase 2: the control plane.** Data operations on Postgres, settings and archives, the gateway, git, approvals, container leases. Tested with a hostile client: another user's data, an old lease number, repeated and malformed calls, a changed address, an internal address.

**Phase 3: the container.** The boot path, saved work, idle stop, version check.

**Phase 4: running it.** Provisioners, networks, events between servers, progress in the window. End-to-end tests in CI on a real Docker engine and a kind cluster, with containers and control-plane servers killed in the middle of a turn.

**Phase 5: switch.** Remove everything in the "Removed" column. Rewrite the Helm chart and the guides.

## Phase 0 results

All of it ran on one machine with throwaway code. Vendors and the git host were local stand-ins, so no real account was used.

| Question                                                                           | Result                                                                                                                                                                                          |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What does saving each step over the network add?                                   | **5 ms a step**, 10 ms with 2 ms of added network delay, 27 ms with 10 ms. In a run of 150 steps with 2 ms delay: 14 ms a step, against 35 ms when whole checkpoints are sent                   |
| How much is sent?                                                                  | 150 steps: 3.2 MB with new messages only, 33 MB with whole checkpoints                                                                                                                          |
| Does a streamed answer feel the same through the gateway?                          | **Yes.** Pieces sent 15 ms apart arrived 15 ms apart (95% within 16 ms), direct and through the gateway                                                                                         |
| Can every provider use it?                                                         | **Yes, with one change.** OpenAI, ChatGPT sign-in, Anthropic, OpenRouter, OpenCode, custom and Ollama work as they are. Google ignores our `fetch` and needs the gateway as its address instead |
| Can connectors use it?                                                             | **Yes**, with the real client library. The token was added in the gateway                                                                                                                       |
| Does git work through the control-plane address?                                   | **Yes:** clone, SSH addresses, submodules, partial clone, a 5 MB LFS file, push. A push to a forbidden branch was refused. The credential was nowhere in the container's files                  |
| Can `gh` be used?                                                                  | **Yes**, over its local socket                                                                                                                                                                  |
| Can Docker containers be kept from internal addresses without host firewall rules? | **Yes**, as described under Network. The host, database, metadata address and other networks were all unreachable                                                                               |
| Do common programs work behind the proxy?                                          | npm, pip, curl, git and Python do. Node's `fetch` does with its setting. SSH does not                                                                                                           |
| Does the Kubernetes network policy hold?                                           | **Yes**, on k3s: database, other users, node, Kubernetes API, metadata and direct internet were all blocked                                                                                     |
| How long until a container is ready?                                               | Docker **1.0 to 1.3 s**, Kubernetes **1.6 to 1.8 s**, with the image present                                                                                                                    |
| Can unfinished git work be saved and restored?                                     | **Yes**, including staged and unstaged parts of one file, several branches, a stash, renames, links and file modes. It took 0.2 to 0.7 s                                                        |

**No result stands in the way of the design.** The changes it led to are worked into the sections above.

**It also showed a gap in what runs today:** a container on an ordinary Docker network, as the current Docker provisioner uses, can reach services listening on the host. Until the new design is there, operators should block that with firewall rules.

**Still open**, because it needs real accounts, real data or other machines:

- Real vendors and a real git host through the gateway.
- The size of real conversations. The test used tool results of 6 KB.
- Large repositories, and pulling the image on a node that does not have it.
- A managed Kubernetes cluster and its network plugin. The test cluster also needed a workaround for a limit of the test machine, unrelated to the design.
- The oldest Docker version with the `isolated` setting. It was tried on version 29.
- Whether a container keeps working when its control-plane server is replaced. This belongs to Phase 4.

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

- Everything under "Still open" in the Phase 0 results.
- Memory in use during a run.
- The code was read where it touches this design, not in full. The query count comes from a text search.
