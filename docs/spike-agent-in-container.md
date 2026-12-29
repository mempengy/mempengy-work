# Design spike: one container per user, with the agent loop inside

Status: **proposal, nothing built.** Written 2026-12-29 against `dev-b17mh5`. Items marked **Measured** were tried for this spike; "Not verified" lists what was not.

## The proposal

On a server with several users, each user gets one container. The agent loop, its tools, features and files all run there, the same way they run on Desktop. The control plane signs people in, keeps their data and secrets, starts and stops containers, and passes messages between windows and containers.

What was asked for:

1. The agent loop runs in the user's container, as on Desktop.
2. Conversation history, settings and installed plugins are kept in the database or blob storage, managed by the control plane. Skills and plugins are copied in at start.
3. A container lives until it is stopped for inactivity.
4. Full access means the whole container.
5. The loop's code is read-only to the agent.
6. The `solo` and `team` deployments go. Every multi-user setup uses at least the Docker provisioner.

**Recommendation: go ahead**, after a prototype that settles the open risks (Phase 0). The idea holds up, with one correction to point 5: read-only code does not stop the agent from acting as the loop. The design below therefore trusts the container only as far as its own user.

## Why change

Today the loop runs in the shared server and only commands and file work go to the user's computer (decision 1 of [stage-3-roles-and-topology.md](./stage-3-roles-and-topology.md)). Everything in the server must therefore keep users apart by itself: owner rules on every query, containers of objects per user, hidden folders, refused command connectors, `isHere` checks. Each new feature has to get this right, and past leaks came from places that did not. With several servers, skills, plugins and settings also need a shared disk or code that merges changes.

With a container per user, the operating system does the separating, and one process at a time writes a user's data.

What we give up: that Stage 3 decision kept every credential and the database away from the machine that runs the user's commands. The new design keeps the credentials away too, but the loop's own access token now sits next to the user's shell. That is acceptable only if the token can do nothing beyond that one user's data. This is the rule the rest of the design follows.

## What runs where

| Control plane (shared, trusted)                          | User's container (one user, not trusted)               |
| -------------------------------------------------------- | ------------------------------------------------------ |
| Sign-in, sessions, serving the web app                   | Agent loop, prompts, runs, subagents                   |
| Secrets: model keys, connector tokens, git credentials   | Tools, shell, files, search, git, language servers     |
| Outgoing calls that need a secret                        | All features (Huddle, code review, office, browser)    |
| Kept data: history copies, settings, plugins, artifacts  | Working copy of the history, settings, skills, plugins |
| Starting, stopping and finding containers                | Command connectors, now safe to allow                  |
| Limits, usage and audit                                  | The handlers that answer the window's requests         |
| Passing requests and events between window and container | Project files, on the user's volume                    |

The container opens one connection to the control plane and listens on no port. The control plane never opens a connection to it.

Desktop does not change: it is already "the container", with a local disk in place of the control plane's storage.

## Starting and stopping

**Start.** Opening a window or sending a message starts the container if none is running:

1. The control plane takes the user's container lease (one row per user, with a number that goes up each time).
2. The provisioner starts the container with the user's volume and a one-use join token, as it does today.
3. The container joins, then fetches the history, settings, skills and plugins it does not already have on its volume.
4. The loop boots and the control plane begins passing requests through.

**Measured** with the real server build in Docker 29 on this machine, image already present, new user, five starts: the container was up in 0.2 s and the server ready in **1.0 to 1.3 s**. It used about **160 MB** of memory when idle. Kubernetes adds scheduling and attaching the volume, which was not measured.

**Idle.** The container stops after 30 minutes (configurable) with no run, no background job, no waiting timer and no request from a person. An open window alone does not keep it running; the next action starts it again.

**Stopping.** The container finishes sending its history, tells the control plane it is done, and exits.

**Crash or lost node.** The next start restores the last history the control plane received. A turn that was under way shows as cut off, with the existing "Resume where Pengy left off" button. It is not resumed automatically, because a tool call may already have had its effect.

**Two at once.** Every write to the control plane carries the lease number. If a slow container comes back after being replaced, its writes are refused and it exits. This is the existing `RunLeases` idea, applied per user instead of per chat.

**Work while stopped.** Nothing runs. Today there is no scheduled work that needs it: chats wake only when their own background job ends, and a running job keeps the container up. If schedules are added later, the control plane holds the time and starts the container.

## Conversation history

This is the largest choice in the design.

| Option                                                  | Loop code                                            | Main drawback                                                      |
| ------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------ |
| **A. SQLite in the container, copied out continuously** | Unchanged from Desktop                               | Old chats can be read only with the container running              |
| B. A control-plane API for each store                   | About 380 query sites in 39 files move behind an API | Large, slower, and every feature needs a server half               |
| C. The container sends SQL to the control plane         | Small change                                         | The agent can send any SQL to the shared database                  |
| D. SQLite on the user's volume only                     | Unchanged                                            | Losing the volume loses the history; no copy the control plane has |

**Recommended: A.** The loop writes to a local SQLite file exactly as on Desktop. SQLite records each change in a log file before it merges it into the database. The container sends each new piece of that log to the control plane, which stores it in blob storage with a small index in Postgres. From time to time the container sends a fresh full copy, and the older pieces are dropped after a retention period. A restore is the last full copy plus the pieces after it.

This matches "runs the same way it runs on Desktop", and it means history no longer lives in shared tables, so there is no query that could return someone else's chat.

**Measured** with a throwaway program: a writer made commits of about 210 KB in a database shaped like ours (rows, full-text index, checkpoints). It was killed without warning in **23 rounds**, 20 at 20 MB and 3 at 200 MB. Every restore had all commits whose log had been copied, and passed SQLite's integrity check. Opening the restored copy took 0.25 to 0.37 s. The copy went to the same disk, so network time and a failed or partial upload are not covered.

Consequences to accept:

- **Up to about a second of history can be lost** if a node dies before the last piece is sent. A stopped container loses nothing, and neither does a crashed one whose volume survives.
- **The log must not be merged before it is sent.** The container controls when SQLite merges it, and starts a new full copy each time.
- **Feature databases** are separate SQLite files on Desktop. Each is sent the same way.
- **Old copies are kept for some days**, because the agent can damage its own database file.
- **The size of real checkpoints is unknown.** It decides upload volume and restore time. Phase 0 measures it on real data.

Artifacts and uploads go to blob storage through the control plane, which counts them against the user's limit.

## Settings, skills and plugins

The control plane keeps them in the tables from the paused work: `user_texts` for settings, connector definitions and the plugin list, and `user_folders` for skills and plugins as packed archives.

- At start the container gets the current texts, plus the archives whose fingerprint differs from the copy on its volume.
- A change is sent back with the revision it was based on. With one writer per user, a mismatch means something is wrong: the write is refused and the container reads again. No merging is needed.
- Built-in skills and operator plugins ship read-only with the code.
- Secrets are never part of these texts. The container sees only that a secret is set.

## Secrets and outgoing calls

The container never receives a stored secret. Calls that need one go to the control plane, which adds it and forwards the call. Git already works like this (`packages/core/src/git-egress`); the same tunnel is extended.

| Secret                               | How it is used                                                                                                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Model keys, sign-ins, managed models | The provider registry already accepts its own `fetch`. In a container that `fetch` goes to the control plane, which also refreshes sign-ins and counts usage |
| Keys lent by Desktop                 | Held in memory by the server that holds the container's connection, for the turn only, as today                                                              |
| Connector (MCP) tokens               | The sign-in moves to the control plane. Calls to a connector's address are forwarded with the token added                                                    |
| GitHub and GitLab for code review    | Same forwarding, instead of the feature reading the token                                                                                                    |
| Web search keys                      | Same forwarding                                                                                                                                              |
| Git credentials                      | As today                                                                                                                                                     |
| Secrets a command connector needs    | Must be inside the container to work. The person is told the agent can read them                                                                             |

Rules this needs:

- **A secret is tied to its address when the person enters it.** Otherwise the agent could change a provider's address and have the key sent to itself.
- **The person changes secrets and addresses from the window, straight to the control plane.** The container can ask for neither.
- **Forwarding must not reach internal addresses.** Custom providers and connectors let a user choose the address, so the control plane refuses private and metadata addresses unless the operator allows them.
- **Usage is counted in the control plane**, since numbers reported by the container cannot be trusted for limits.

Not every provider uses the injected `fetch` for everything: Google's model list does, its chat calls do not. Each provider has to be checked.

## What the agent can and cannot do

**Measured** in a container without extra privileges, with the code mounted read-only and the agent running as the same user as the loop:

| The agent tries to                               | Result    |
| ------------------------------------------------ | --------- |
| Change the loop's code, or remount it writable   | Refused   |
| Read the loop's environment, including its token | **Works** |
| Open the loop's memory                           | **Works** |
| Attach a debugger to the running loop            | **Works** |
| Copy the code, change the copy                   | **Works** |

So the read-only mount protects against accidents and guarantees that every start is clean. It is not a security boundary. **Whatever the loop may ask of the control plane, the agent may ask too.** Hence:

- The container's token works for one user and one lease number, and only for a short list of calls: history, settings, blobs, forwarding. It cannot use the window's API, add a secret, create a join token or change a limit.
- **Approvals that matter are checked by the control plane.** When someone allows a chat to use a git credential, the click goes from the window to the control plane, not through the container. Approvals inside the container, such as "may I run this command", guard against mistakes only.
- **An agent misled by hostile text can still use what its user has**: spend the model budget, call connected services, and send files out over the network. A container does not solve that. Limits, git approval, the push prefix and network rules reduce it.
- The web app is served by the control plane, never by the container.
- Containers cannot reach each other, the database, blob storage or the cloud's metadata address. Kubernetes needs a network policy and a network plugin that enforces it. Docker needs a network per user, because containers on one network can reach each other.

Running the loop and the commands as two different users inside the container would protect the token. It is not proposed: it moves away from "same as Desktop" and complicates file ownership, to protect a token that reaches only the user's own data.

**Isolation strength.** A normal container shares the host's kernel. Operators with untrusted users should set a stronger runtime such as gVisor or Kata; the Kubernetes provisioner needs an option for it.

## The read-only code

Two ways to deliver it, both read-only to the agent:

- **In the image**, owned by root. Simplest, and nothing is copied at start.
- **On a separate read-only mount**, as proposed. The operator can then choose any base image with their own tools. On Kubernetes it takes a copy step at each start, or a newer volume type.

Recommended: start with the image, add the mount when custom base images are wanted.

**Upgrades.** A new control plane meets containers still running the old code. The container states its version when it joins. An idle one is replaced at once, a busy one when its run ends, with a deadline. The control plane must therefore understand the previous version. Database changes run in the container on its own SQLite file, so a history written by a newer version must not be opened by an older one.

## Project files

- **Recommended: one volume per user**, kept when the container stops: a Docker volume or a Kubernetes volume claim. It holds projects, caches and the working copy of the history.
- It is created on first start and deleted with the user, never by an idle stop.
- The existing `locations` and `backing` settings (home folders on NFS and so on) stay.
- Without storage, files are scratch and the existing unsaved-work guard applies.

The Kubernetes provisioner can attach a claim today but does not create one per user. Docker has no named volume per user yet.

## Several control-plane servers

A window may reach server 1 while the user's container is connected to server 2. The database records which server holds each container (`nodeId` already exists for computers), and server 1 passes requests and events on to server 2.

All traffic of one container uses one connection, so it always reaches the same server. That also closes today's gap where a lent Desktop key works only on the server that received it. The risk is one large transfer holding up the rest; large files should go in pieces, or on a second connection to the same server.

If a control-plane server restarts, its containers reconnect to another. A run survives this, but a model call that was being forwarded fails and must be retried by the loop.

## Deployments afterwards

| Today        | Afterwards                                                                        |
| ------------ | --------------------------------------------------------------------------------- |
| Desktop      | Unchanged                                                                         |
| `solo`       | Removed. One person self-hosting uses the Docker setup with one user              |
| `team`       | Removed                                                                           |
| `docker`     | The smallest server setup                                                         |
| `kubernetes` | As now, for larger installations                                                  |
| `process`    | Kept for development and tests only; the server refuses it when sign-in is set up |

This is a breaking change for anyone who runs the single-container server: it will need access to a Docker engine. That access amounts to root on the host, so the setup keeps the existing advice to put a restricted socket proxy in front of it.

## What happens to today's code

| Kept                                                            | Dropped once the shared loop is gone                                                                |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Provisioners, join tokens, runtime records, locations           | Sending each command and file read to a remote computer (`workspace/remote/client.ts`, `server.ts`) |
| Git egress, extended to other secrets                           | `provision_compute` and "no computer attached" states: there is always one                          |
| Sign-in, sessions, pairing, managed models, audit               | Opening many users' objects in one process (`UserContainers` with more than one)                    |
| Blob storage, limits                                            | History tables, owner rules and row security for history on the shared database                     |
| The channel's socket, reconnect and keep-alive code             | Run leases per chat across servers                                                                  |
| The `solo` boot path, which becomes what a container runs       | `isHere`, `folder-access`, refusal of command connectors                                            |
| Owner rules and row security for the control plane's own tables | `mempengy --join` for a person's own computer (decision 4)                                          |

**The paused work (`edbe3fa`).** Kept: the two tables, the packed archives, the import of existing files. Dropped: hiding other users' folders from commands, skill copies per user on a shared server, and merging changes from several servers. The two-server bug found there disappears with the merging.

**The security fixes (`909a7d6`)** stay until the shared server is really gone. They protect what is deployed now.

## Moving existing users

1. Settings, connectors, skills and plugins: the paused import, with secrets separated out.
2. History: for each user, copy their rows from Postgres into a SQLite file and upload it as their first full copy. `packages/core/src/transfer` already exports and imports a library, checkpoints included. It gives documents and comments new numbers when the target already has some, so the target must be empty. Feature databases have to be checked separately.
3. Project folders on the server's disk: copied to the user's volume.
4. The old tables stay untouched for one release, so going back is possible.

## Plan

Each phase ends with something that works, and the current server keeps working until Phase 4.

**Phase 0: prototype, thrown away afterwards.** One user, Docker, the present server build as the container. Send the history out over the network, forward model calls, kill the container in the middle of a turn, restore. Then the same on a small Kubernetes cluster. It must answer:

- How long from click to first answer after an idle stop? Proposed limit: 5 s on Docker, 15 s on Kubernetes with the image present.
- How much history does a real user's turn produce, and how large does a year of it get?
- Does a streamed answer feel the same when forwarded?
- Can every model provider be forwarded?

**Stop and reconsider if** cold start stays far over the limit, or real history is too large to send continuously. The fallback for the second is to keep checkpoints on the volume only and send the readable transcript.

**Phase 1: control-plane services.** Container lease, history storage, settings and archives, forwarding for models, connectors, search and code review, each limited by the container's token. Test with a hostile client: every call tried with another user's data, an old lease number, a changed address and an internal address.

**Phase 2: the container.** A boot path that is Desktop's without a window, restore at start, sending history, idle stop, version check.

**Phase 3: provisioners and passing messages.** Volumes and networks per user, relay between windows and containers, several control-plane servers, start-up progress in the window. End-to-end tests on a real Docker engine and a kind cluster in CI.

**Phase 4: switch and remove.** Migration, then remove `solo`, `team`, the shared loop and the code in the "Dropped" column. Update the Helm chart and guides.

## Decisions needed

| #   | Question                                              | Recommendation                                                                                        |
| --- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 1   | Where does history live?                              | SQLite in the container, sent continuously to blob storage (option A)                                 |
| 2   | May up to a second of history be lost if a node dies? | Yes. Waiting for every write to arrive would slow each step                                           |
| 3   | Are project files kept when a container stops?        | Yes, on one volume per user                                                                           |
| 4   | Can people still join their own computer to a server? | No. Whoever wants the agent on their own computer uses Desktop. Keeping it means keeping both designs |
| 5   | Is the agent root in its container?                   | No by default; the operator may allow it. Installed system packages vanish at an idle stop either way |
| 6   | Can containers reach the internet?                    | Yes by default, never internal addresses. The operator can restrict it                                |
| 7   | Code in the image or on a mount?                      | Image first, mount later                                                                              |
| 8   | One container per user, or per project?               | Per user. Projects of one user can then reach each other's files, as on Desktop                       |

Decisions 1 and 4 change the plan most.

## Not verified

- Kubernetes: start time, volumes, network policy. Only Docker was run, on one machine, with the current server build and not with a restored history.
- Sending history over a network, and with the real application writing it.
- Forwarding of model calls, streaming included.
- Real history sizes. The test data was generated.
- Memory in use during a run; 160 MB is an idle server with no chat open.
- Upgrades between versions.
- The code was read where it touches this design, not in full. The query count comes from a text search.
