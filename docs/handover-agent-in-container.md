# Handover: the agent in a container

For an agent or person who takes over this work. State as of 30 December 2026.

Read these first: `CLAUDE.md`, [the design and its 16 decisions](spike-agent-in-container.md), and [the contract between the two sides](container-contract.md).

## The goal

Each server user gets one disposable container that runs the agent loop, tools and files. The control plane keeps all lasting data, secrets and sign-ins. Desktop keeps working as it does today.

This is now the server's sole mode (Phase 5 switchover complete). It needs PostgreSQL (`PENGY_DATABASE_URL`), `PENGY_SECRET_KEY`, and a provisioner (`process`, `docker`, or `kubernetes`).

## Phases

| Phase              | What it is                                                                                      | Status                              |
| ------------------ | ----------------------------------------------------------------------------------------------- | ----------------------------------- |
| 0. Trials          | Quick tests of the riskiest ideas; results are in the design document                           | Done                                |
| 1. Data interface  | All saved data goes through one typed interface                                                 | Done                                |
| 2. Control plane   | Data, secrets, sign-ins, gateway, git address                                                   | Done                                |
| 3. Container       | The agent running in the user's own container                                                   | Done                                |
| 4. Real deployment | Real Docker and Kubernetes runs, network rules, progress in the window, full end-to-end tests   | Built; see what is not proven below |
| 5. Switch over     | The new design becomes the sole server mode; legacy server, joined compute, and feature flag removed | Done                                |

All of Phase 4 is built. What was fixed last, and how it was tested, is in [Phase 4: what is left](#phase-4-what-is-left); what nobody has tried yet is in [Not proven yet](#not-proven-yet). Phase 5 needs separate approval.

### Agreed for Phase 4: progress in the window

While a container starts, the chat shows one line where the reply will appear: "Starting your session…", then "Getting _my-app_ ready…", then "Restoring your unsaved work…", then "Thinking…". Panes show the same step.

- It never blocks the window and is not saved in the chat.
- Stop works, and returns the message to the box. The elapsed time shows after about 10 seconds.
- Only failures and interrupted turns stay, each with a button.
- The user chose the word "session" for what people see. Messages about accounts say "sign-in".

## Phase 4: what is left

A review on 29 December 2026 found six faults. The user decided how to fix each one, and asked for all six to be built, with this page kept current after each step.

| Fault                                                                                                      | Fix                                                                                                                                                  | State |
| ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| A lent Desktop key was refused when the container's request reached another control plane copy.            | Encrypted token, carried by the container (`access-tokens.ts`, `call-tokens.ts`, `token-access.ts`)                                                  | Built |
| Git approvals had the same fault.                                                                          | Checked in the agent loop (`credential_access`); git proxy keeps secret isolation and policy enforcement                                             | Built |
| Stop, pressed while a session starts, could reach another copy, and the message was still sent.            | The message being prepared is a row in Postgres (`submissions.ts`, `prepare-submissions.ts`)                                                         | Built |
| When a container or its copy died, requests it never received failed.                                      | They wait up to 2 minutes and are sent once (`delivery.ts`, `pending-calls.ts`, `peers.ts`). A delivered request is never sent again                 | Built |
| "Starting your session…" stays on screen if the control plane dies at that moment.                         | When the request fails or the connection is lost, show "Couldn't start your session" with Try again. The message stays in the box, nothing is resent | Built |
| On Docker, about 29 users can have a session at once: each gets a network, and the address ranges run out. | Keep one isolated network per user, with 16 addresses each, from a range the operator can set (`docker-network.ts`)                                  | Built |

How the first four work is in the [container contract](container-contract.md), under "More than one control-plane server". Their tests are `container-tokens.test.ts` (two copies behind one address: `startBehindOneAddress`) and `container-servers.test.ts`.

The window's line is followed by `packages/ui/src/session-progress.ts`: while the window's own request is open its answer decides; when the event connection is lost and another window sent the message, the line turns into the failure at once. Tests: `workspace-starting.test.ts`.

The Docker range is `compute.networkRange` (default `10.213.0.0/16`, `packages/core/src/provisioning/subnets.ts`). The server asks for one /28 after another until Docker has it free, because the socket proxy does not let it list networks. On Docker 29.10.2, 60 users had a container at once, and a full range was refused with a message that names the setting. One shared Docker network was considered and dropped: with `enable_icc=false`, the agent cannot reach the control plane either.

A trial in a real browser (server and container killed on purpose) found four more faults, now fixed:

- A message sent just as its container died waited 30 seconds and then failed, because the preparing call counted as delivered. It now goes to the next container.
- Calls that waited for a container used up the browser's six connections, so neither the message nor Stop could leave the page. Slow calls now answer over the event connection (`apps/server/src/late-answers.ts`).
- In a new chat, the text vanished from the box while the message was on its way.
- In a new chat, the line "Starting your session…" was not shown.

After the fixes the trial passed: "Starting your session…", server killed, "Couldn't start your session", the text still in the box, nothing sent after the restart, and an answer after "Try again".

`bash deploy/agent-smoke.sh docker` passed on Docker 29.10.2 with these changes. Its image was the earlier one with the new server and web build copied in. Kubernetes has not been run with these changes.

Results on 30 December 2026, on Linux:

- `npm test`: 3,162 pass, 1 fails ("makes it for a files call and for a background job, not only for a command"). It failed before this work too, in this environment.
- Types and format are clean. Lint has nothing new.
- PostgreSQL 16: 201 pass (3 skipped), 415 pass for `two-users-*`, 7 pass for `container-server`. One test, "the chats and settings one server changes are read again by the other" in `cluster.test.ts`, failed at first: it made one change and lost it when the second server was not listening yet. It now makes changes until one gets through.
- That run also showed that a database error at the moment a container became ready, or when a git host refused a credential, was not handled and could end the server. Both are handled now (`hub.ts`, `git-credentials.ts`). After these two fixes the container and git tests were run again, not the whole of `npm test`.

Phase 5 has not been started and needs the user's go-ahead.

## Branches

`dev-b17mh5` includes all Phase 4 changes (fast-forwarded from `dev-b17mh5-openai`). The backup branches `phase2`, `phase2b` and `phase3` are merged into it. They are still on GitHub, because this session was refused when it tried to delete them; they can be deleted.

## The last follow-up: Git repository URLs for Code projects

The user asked for this because projects on the new server have no folder path to show. Work projects stay as they are.

- The server advertises the capability `repositoryProjects`. The project dialog then asks for a Git repository URL and shows it again in the settings, and the message box accepts a project that has only a URL. The helpers are in `packages/ui/src/state/project-source.ts`.
- Code Review lists such projects by address. `context.openFolder` turns the address into the container's clone (`openRepository` in `packages/core/src/container/runtime/projects.ts`).
- A browser no longer makes calls that only Desktop can answer. Before this, a page on the new server opened with the error "This server does not answer that call."

It was tried in a real browser on the new server, with containers as processes: creating a project, reopening its settings, and listing a repository's branches in Code Review all work.

## Phase 4 log

- Started Rancher Desktop with its existing Moby and Kubernetes settings. The deployment needs isolated networks, a restricted outgoing proxy, and a test that kills a container and a server during a turn. The process tests are the baseline.

- Added a cancellable preparation call before `chat:submit`, transient session, project and restore progress, and a retry button. The composer retains the draft until the message is accepted. Typecheck passed. PostgreSQL 16 is running in a disposable Docker container with the CI roles.

- Added an outgoing proxy, restricted Docker socket routes, and the opt-in Helm example `topology-agent-in-container.yaml`. Docker creates one isolated bridge per lease, and Kubernetes allows DNS, the hub and the proxy. The optional runtime class is `hub.compute.runtimeClassName`.
- Fixed canonical project paths on macOS. All 14 saved-work tests passed. Added tests for Stop during preparation, version refusal and retry, proxy address checks and the shared progress clock.
- `bash deploy/agent-smoke.sh docker` and `bash deploy/agent-smoke.sh kubernetes` use the `pengy-phase4:trial` image, a temporary PostgreSQL database and a stand-in model. After adding a bounded peer check before forwarding (`peers.ts`), both Docker and Kubernetes passed all checks: tool execution, UID 1001, outgoing proxy, direct egress blocking, agent kill recovery, and hub kill while the same agent finishes the turn.
- Added a unit test in `tests/main/container-servers.test.ts` covering dead-peer fast-fail and reconnection.
- Resolved 3 lint warnings in modified files (`ComposerToolbar.tsx`, `hub.ts` via `pending-calls.ts`, `config.ts`) and 2 `short-names.test.ts` violations (`agent.ts`, `tool-drafts.ts`), lowering the `short-names` baseline for `agent.ts` from 11 to 8. All 31 changed files pass `oxlint` with 0 warnings and 0 errors.
- Verified `npm run format`, `npm run typecheck`, `npm run build:server`, `helm lint` on all 16 example values files, `docker compose config -q`, `npm test` (3,163 pass; only macOS-vs-Linux environment tests fail), and PostgreSQL suites (`--test-concurrency=4`: 196 pass + `container-events.test.ts` 8/8 standalone; `two-users-*.test.ts` 415/415 pass). `tests/main/container-server.test.ts` could not bind port 443 unprivileged on macOS and remains for Linux CI.

## Known limits

- Git approval prompts are checked in the agent loop (`credential_access`) like every other tool approval; the control plane's git proxy still enforces secret isolation, `allowedHosts`, `pushBranchPrefix` and audit.
- Pending connector OAuth callbacks and provider device-code sign-ins live in PostgreSQL (`oauth_pending_states`) so they survive replica restarts.
- The copies of the folder made before and after each turn (`packages/core/src/snapshots.ts`) are lost when a container restarts. After that, rewinding a chat cannot put files back. The files themselves are saved work and are kept.
- A container that dies without saying so is replaced only after 30 seconds of silence (`LEASE_SILENCE_MS`). A call made in that time waits for the new container; one the dead container was already sent fails.
- Containers as processes are not isolation between users. They are for trials and tests.
- The managed model list is fixed when the server starts.
- The control plane refuses to start behind an outgoing proxy.
- If a server dies between a vendor's renewal of a sign-in and saving it, the person signs in again.
- Huddle message numbers can be guessed by another user's container.

## Not proven yet

- Two control planes behind one address have run only in tests, not on real Docker or Kubernetes.
- Kubernetes has not been run since the six fixes.
- Docker 29.9.2 and Rancher Desktop k3s 1.37.4 ran the image. The CI job also targets kind. The GitHub job and a managed cluster are unverified.
- The proxy reached the npm registry. Real `gh` and the operator's own proxy remain unverified.
- Installing a skill from GitHub with a real download, and the new CI job on GitHub, have not been seen working.

## Code map

| Path                                               | What is there                                                               |
| -------------------------------------------------- | --------------------------------------------------------------------------- |
| `packages/core/src/data/`                          | The data interface, its dispatcher and database implementations             |
| `packages/core/src/container/protocol.ts`          | Types both sides share                                                      |
| `packages/core/src/container/control/`             | Control plane: leases, writes, gateway, git, events, user data              |
| `packages/core/src/container/runtime/`             | Container: joining, connection, saved work, stopping                        |
| `packages/core/src/container/placement.ts`         | Which side answers each core window call; features say it in their contract |
| `packages/core/src/ipc/{control,working,split}.ts` | Window handlers of each side                                                |
| `apps/server/src/container-control.ts`             | The new server's start                                                      |
| `tests/main/container-*.test.ts`                   | Tests of the new design                                                     |
| `tests/support/container-control.ts`               | Stand-in control plane for container tests                                  |

## Checks

- Run `npm run format`, `npm run lint`, `npm run typecheck` and `npm test`. Lint already reports old problems; add no new ones.
- Postgres tests need `PENGY_TEST_POSTGRES`. `.github/workflows/check.yml` shows the roles and the list of files. Also run `tests/main/two-users-*.test.ts` and `tests/main/container-server.test.ts`.
- Last results (macOS, 29 December 2026):
  - `npm run format`, `npm run typecheck`, `npm run build:server`, `helm lint` (all 16 examples), and `docker compose config -q`: all pass; 0 lint warnings/errors on all 31 modified/added files.
  - `npm test`: 3,163 pass (32 skipped, 14 Linux-environment failures on macOS: `git-egress`, `outputs-sync`, `sandbox-bubblewrap`, `workspace-suite` `/etc/hostname`). `tests/short-names.test.ts` passes 3/3.
  - PostgreSQL (`pengy-phase4-db` on `127.0.0.1:32768`, `--test-concurrency=4`): 196 pass / 3 MySQL skipped (1 teardown race on `container-events.test.ts` under concurrency; 8/8 pass standalone), `two-users-*.test.ts` 415/415 pass. `container-server.test.ts` requires unprivileged port 443 (Linux CI).
  - Real container smoke trials (`deploy/agent-smoke.sh docker` and `deploy/agent-smoke.sh kubernetes`): both pass all checks including agent kill and hub kill.
- Review run (Linux, `4d4de7b`): `npm test` 3,133 pass with one known failure ("makes it for a files call and for a background job, not only for a command"); PostgreSQL 196, 415 and 7 pass, 3 skipped, including `container-server.test.ts`; `deploy/agent-smoke.sh docker` passes with an image put together from this build, not by the Dockerfile.
- The user minds waiting for tests. Run one full check and one Postgres run on finished code, and targeted tests while working.

## Rules

From the user:

- The design must be clean and ideal, with no hacks. Effort is no concern.
- The 16 design decisions are final. Stop and ask only if the work contradicts one of them.
- Finish planned work as far as possible, and say why anything is left.
- Use subagents only where the user asks for them.
- Push only to `dev-b17mh5`. No pull request unless asked, and no force-push over others' work.

For the design:

- One place holds the truth, and nothing is merged from two copies. A change is made on the current row under its lock.
- The owner of a request comes from the connection, never from the message.
- Code in `container/runtime/` never imports the database, ciphers or `container/control/`. A test guards this.
- No secret appears in a gateway answer, error text or log line.
- Every data operation has a two-user test; a new one without a test fails the suite.
- Never skip or weaken a test, and never edit an existing migration.
- Desktop and today's server must behave as they do now.
