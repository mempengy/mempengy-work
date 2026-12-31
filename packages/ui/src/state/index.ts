/** What the window knows and what the user can do with it, by subject. Import from here; the files build on each other in one direction. */
export { notice, noticeText, notifyError, pushNotice, type Notice, type NoticeAction } from './notice';
export {
  personaName,
  pickWorkspace,
  providerLabel,
  restartOnboarding,
  selectModelVariant,
  setVariant,
  setWorkspace,
  settings,
  settingsOpen,
  settingsTab,
  updateSettings
} from './settings';
export { connectProviderAuthState, connectProviderUsage, providerAuthStates, providerUsage, refreshProviderUsage, usageLoading } from './providers';
export {
  activeId,
  activeProjectId,
  activeThread,
  activeWorkspaceId,
  allThreads,
  appMode,
  createdThreadIds,
  baseName,
  collapsedProjects,
  effectivePermission,
  fullTree,
  projectById,
  refreshThreads,
  setActiveThread,
  shortPath,
  threadById,
  threads,
  toggleProjectCollapsed,
  workspaceTree
} from './library';
export { actorColor, actorName } from './actors';
export {
  activeProject,
  changeNewChat,
  composerDraftOf,
  composerFocusTick,
  draftText,
  pruneComposerDrafts,
  setComposerDraft,
  focusedNewChat,
  newChatIn,
  setDraftProject,
  setDraftText,
  startNewChat
} from './drafts';
export {
  appPage,
  enterPane,
  goBack,
  goForward,
  newThread,
  openFeaturePage,
  openPlugins,
  pluginSection,
  searchOpen,
  selectThread,
  setAppMode,
  switchWorkspace
} from './navigation';
export {
  createProject,
  createWorkspace,
  deleteProject,
  deleteWorkspace,
  pickProjectFolder,
  refreshWorkspaces,
  renameWorkspace,
  updateProject
} from './projects';
export {
  addCodeProjectFromFolder,
  connectOtherWindows,
  materializeDraftThread,
  moveThread,
  moveThreadWorkspace,
  removeThread,
  renameThread,
  setChatMode,
  setPlanMode,
  setThreadPermission,
  setThreadSandbox
} from './chats';
export { connectOpenRequests, initState } from './start';
export { ago } from './time';
export { hasRepositoryProjects, sourceName, sourceOf } from './project-source';
