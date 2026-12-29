# Window calls, sorted for the container design

Part of [spike-agent-in-container.md](./spike-agent-in-container.md). Each call the server answers today, and who answers it in the new design. The tables in the code are what counts (`container/placement.ts` for the core's channels, each feature's contract for its own); this page lists them by group, and [the contract](./container-contract.md) says what each group means.

## Control plane, from its data (92)

No container is needed.

- **app:** `environment`
- **artifacts:** `blank`, `delete`, `exportDocx`, `exportPdf`, `get`, `getBytes`, `holdCursor`, `list`, `new`, `rename`, `restore`, `save`, `saveBlocks`, `saveBytes`, `search`, `versions`
- **attachments:** `add`, `data`, `remove`
- **code-review:** `dismissPrivateNote`, `getConfig`, `listRecentSessions`, `listSkills`, `setFileViewed`, `setPreferences`
- **codegraph:** `getSettings`, `setDirName`, `setEnabled`
- **comments:** `anchor`, `list`, `pin`, `resolve`
- **data:** `status`, `usage`
- **huddle:** `settings`, `updateSettings`
- **instructions:** `setGlobal`
- **memory:** `clear`, `list`, `remove`
- **plugins:** `addMarketplace`, `refreshMarketplace`, `removeMarketplace`, `toggle`, `uninstall`
- **profile:** `set`
- **projects:** `activate`, `create`, `delete`, `update`
- **scratchpad:** `isEnabled`, `read`, `setEnabled`, `write`
- **settings:** `finishOnboarding`, `get`, `restartOnboarding`, `selectModelVariant`, `setContextLimit`, `setVariant`, `update`
- **sideChats:** `list`
- **skills:** `create`, `importFile`, `list`, `read`, `remove`, `save`, `toggle`
- **threads:** `create`, `createSideChat`, `exportMarkdown`, `list`, `load`, `move`, `moveWorkspace`, `page`, `rename`, `search`, `setMode`, `setPermission`, `setPlan`, `setSandbox`, `titles`
- **usage:** `chat`, `daily`
- **web:** `setSearch`
- **workspaces:** `create`, `delete`, `list`, `rename`

## Control plane, with a secret (34)

Keys, sign-ins and calls to a service with the person's account.

- **code-review:** `cancelSignIn`, `listGitHubPrs`, `listGitHubRepos`, `listGitLabMrs`, `listGitLabProjects`, `removeGitLabServer`, `saveGitLabServer`, `signInGitHubWithToken`, `signInGitLabWithToken`, `signOutGitHub`, `signOutGitLab`, `startGitHubSignIn`, `startGitLabSignIn`
- **gitCredentials:** `add`, `list`, `remove`, `setAutoApproved`
- **mcp:** `add`, `cancelsignin`, `configured`, `remove`, `signin`, `signout`
- **providers:** `addCustom`, `cancelDeviceAuth`, `removeCustom`, `startDeviceAuth`, `usage`
- **settings:** `clearKey`, `connectOllama`, `setKey`
- **web:** `clearKey`, `setKey`, `settings`

## The container if one is ready, else the control plane (35)

What runs, waits or is held in memory is the container's. At rest the answer comes from the data, and no container is started.

- **agent:** `stop`
- **chat:** `attach`, `snapshot`
- **comments:** `delete`
- **huddle:** `clearFocus`, `focus`, `forceStop`, `get`, `listHats`, `listTeams`, `names`, `promoteHat`, `removeHat`, `removeTeam`, `replying`, `saveHat`, `saveTeam`, `stop`, `stopFollowUp`
- **jobs:** `clear`, `kill`, `list`, `output`
- **mcp:** `list`, `pending`
- **plugins:** `discard`, `staged`, `state`
- **queue:** `clear`, `remove`
- **skills:** `discardGithub`, `stagedGithub`
- **threads:** `delete`, `environment`
- **worker:** `list`

## Container (67)

Needs the loop, project files or a program. Starts a container if none is running.

- **agent:** `answer`, `compact`, `resume`, `resumeLost`, `send`
- **browser:** `bounds`, `close`, `control`, `input`, `nav`, `navigate`, `open`, `screenshot`, `still`, `working`
- **chat:** `submit`
- **code-review:** `askPrivateNote`, `cancelReviewRun`, `createComment`, `deleteComment`, `detectLocalPull`, `detectRemote`, `listGitRefs`, `loadGitDiff`, `loadGitHubPr`, `loadGitLabMr`, `openUrl`, `readFileLines`, `replyComment`, `setThreadResolved`, `startFullDiffReview`
- **comments:** `ask`
- **files:** `changes`, `delete`, `read`, `search`, `tree`, `turnChange`, `upload`
- **folder:** `details`, `openRepository`
- **git:** `changes`, `state`
- **huddle:** `add`, `answer`, `end`, `keepGoing`, `release`, `remove`, `removeLimit`, `resume`, `start`
- **instructions:** `draft`, `project`, `saveProject`
- **mcp:** `reload`
- **office:** `reply`
- **plugins:** `inspect`, `install`
- **projects:** `missingFolders`
- **queue:** `release`, `resume`, `sendNow`
- **skills:** `installGithub`, `previewGithub`
- **subagent:** `steer`
- **threads:** `fork`

## Both (4)

A part in the control plane, then a part in the container; see the contract.

- **comments:** `add`, `reply`
- **threads:** `rewind`, `rewindPreview`

## Desktop only, or no longer there (46)

Native dialogs and windows, clearing or moving the whole library, and people's own computers.

- **app:** `takeOpenRequest`
- **capture:** `choose`
- **cli:** `install`, `status`, `uninstall`
- **compute:** `clone`, `folders`, `join`, `list`, `remove`
- **computer:** `mode`, `openPermission`, `session`, `setMode`, `showApp`, `status`
- **data:** `cancel`, `clear`, `export`, `import`, `importPick`, `reset`
- **files:** `open`, `reveal`
- **folder:** `openIn`, `reveal`
- **places:** `connect`, `invoke`, `libraries`, `library`, `list`, `localProviders`, `remove`, `shareKey`
- **projects:** `pickFolder`
- **providers:** `openAuthUrl`
- **skills:** `import`, `reveal`
- **threads:** `export`
- **windows:** `close`, `id`, `paneMovedOut`, `setDragActive`, `tearOut`
- **workspace:** `pick`, `set`

The server itself answers `app:library`, `app:ready` and `server:ping`.
