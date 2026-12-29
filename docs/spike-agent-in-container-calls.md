# Window calls, sorted for the container design

Part of [spike-agent-in-container.md](./spike-agent-in-container.md). Each call the server answers today, and who answers it in the new design. Sorted by reading the core handlers and, for features, mostly by name, so Phase 1 has to confirm each one as it is moved. Phase 1 moved the data behind operations and checked only `code-review` against this sorting: `listRecentSessions`, `setFileViewed` and `dismissPrivateNote` now need stored data only. `createComment`, `replyComment`, `setThreadResolved` and `deleteComment` act on the open review; one that is no longer in memory is opened again from its stored session, which for a local diff reads the repository and so needs the container. They belong under "Both" rather than under "Control plane, with a secret" until the review's remote state is kept. The other calls have not been re-checked.

## Control plane, from its data (109)

No container is needed.

- **app:** `environment`, `library`, `ready`
- **artifacts:** `blank`, `delete`, `exportDocx`, `exportPdf`, `get`, `getBytes`, `holdCursor`, `list`, `new`, `rename`, `restore`, `save`, `saveBlocks`, `saveBytes`, `search`, `versions`
- **attachments:** `add`, `data`, `remove`
- **chat:** `attach`, `snapshot`
- **code-review:** `dismissPrivateNote`, `getConfig`, `listRecentSessions`, `listSkills`, `openUrl`, `setFileViewed`, `setPreferences`
- **codegraph:** `getSettings`, `setDirName`, `setEnabled`
- **comments:** `anchor`, `list`, `pin`, `resolve`
- **data:** `status`, `usage`
- **huddle:** `clearFocus`, `focus`, `get`, `listHats`, `listTeams`, `names`, `promoteHat`, `removeHat`, `removeTeam`, `saveHat`, `saveTeam`, `settings`, `updateSettings`
- **instructions:** `setGlobal`
- **memory:** `clear`, `list`, `remove`
- **plugins:** `discard`, `removeMarketplace`, `staged`, `state`, `toggle`, `uninstall`
- **profile:** `set`
- **projects:** `delete`
- **queue:** `clear`, `remove`
- **scratchpad:** `isEnabled`, `read`, `setEnabled`, `write`
- **server:** `ping`
- **settings:** `finishOnboarding`, `get`, `restartOnboarding`, `selectModelVariant`, `setContextLimit`, `setVariant`, `update`
- **sideChats:** `list`
- **skills:** `create`, `discardGithub`, `list`, `read`, `remove`, `stagedGithub`, `toggle`
- **threads:** `create`, `createSideChat`, `exportMarkdown`, `fork`, `list`, `load`, `move`, `moveWorkspace`, `page`, `rename`, `search`, `setMode`, `setPermission`, `setPlan`, `titles`
- **usage:** `chat`, `daily`
- **web:** `setSearch`
- **workspaces:** `create`, `delete`, `list`, `rename`

## Control plane, with a secret (38)

Keys, sign-ins and calls to a service with the person's account.

- **code-review:** `cancelSignIn`, `createComment`, `deleteComment`, `listGitHubPrs`, `listGitHubRepos`, `listGitLabMrs`, `listGitLabProjects`, `removeGitLabServer`, `replyComment`, `saveGitLabServer`, `setThreadResolved`, `signInGitHubWithToken`, `signInGitLabWithToken`, `signOutGitHub`, `signOutGitLab`, `startGitHubSignIn`, `startGitLabSignIn`
- **gitCredentials:** `add`, `list`, `remove`, `setAutoApproved`
- **mcp:** `add`, `cancelsignin`, `configured`, `remove`, `signin`, `signout`
- **providers:** `addCustom`, `cancelDeviceAuth`, `removeCustom`, `startDeviceAuth`, `usage`
- **settings:** `clearKey`, `connectOllama`, `setKey`
- **web:** `clearKey`, `setKey`, `settings`

## Container (59)

Needs the loop, project files or a program. Starts a container if none is running.

- **agent:** `answer`, `compact`, `resume`, `resumeLost`, `send`, `stop`
- **browser:** `bounds`, `close`, `control`, `input`, `nav`, `navigate`, `open`, `screenshot`, `still`, `working`
- **code-review:** `cancelReviewRun`, `detectLocalPull`, `detectRemote`, `listGitRefs`, `loadGitDiff`, `readFileLines`, `startFullDiffReview`
- **files:** `changes`, `delete`, `read`, `search`, `tree`, `turnChange`, `upload`
- **folder:** `details`, `openRepository`
- **git:** `changes`, `state`
- **huddle:** `forceStop`, `stop`, `stopFollowUp`
- **instructions:** `draft`, `project`, `saveProject`
- **jobs:** `clear`, `kill`, `list`, `output`
- **mcp:** `list`, `pending`, `reload`
- **office:** `reply`
- **plugins:** `addMarketplace`, `inspect`, `refreshMarketplace`
- **projects:** `activate`, `missingFolders`
- **queue:** `release`, `resume`, `sendNow`
- **skills:** `previewGithub`
- **subagent:** `steer`
- **worker:** `list`

## Both (28)

The data part and the container part have to be separated. Most of these save something and then start, stop or tell the agent.

- **chat:** `submit`
- **code-review:** `askPrivateNote`, `loadGitHubPr`, `loadGitLabMr`
- **comments:** `add`, `ask`, `delete`, `reply`
- **huddle:** `add`, `answer`, `end`, `keepGoing`, `release`, `remove`, `removeLimit`, `replying`, `resume`, `start`
- **plugins:** `install`
- **projects:** `create`, `update`
- **skills:** `import`, `installGithub`
- **threads:** `delete`, `environment`, `rewind`, `rewindPreview`, `setSandbox`

## Desktop only, or no longer there (39)

Native dialogs and windows, clearing or moving the whole library, and people's own computers.

- **app:** `takeOpenRequest`
- **capture:** `choose`
- **cli:** `install`, `status`, `uninstall`
- **compute:** `clone`, `folders`, `join`, `list`, `remove`
- **data:** `cancel`, `clear`, `export`, `import`, `importPick`, `reset`
- **files:** `open`, `reveal`
- **folder:** `openIn`, `reveal`
- **places:** `connect`, `invoke`, `libraries`, `library`, `list`, `localProviders`, `remove`, `shareKey`
- **projects:** `pickFolder`
- **providers:** `openAuthUrl`
- **skills:** `reveal`
- **threads:** `export`
- **windows:** `close`, `id`, `paneMovedOut`, `setDragActive`, `tearOut`
- **workspace:** `pick`, `set`
