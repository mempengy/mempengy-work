/** What the window knows and what the user can do with it, by subject. Import from here; the files build on each other in one direction. */
export { notice } from './notice';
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
export {
  addCustomProvider,
  cancelDeviceAuth,
  clearKey,
  connectOllama,
  connectProviderAuthState,
  connectProviderUsage,
  openProviderAuthUrl,
  providerAuthStates,
  providerUsage,
  refreshProviderUsage,
  removeCustomProvider,
  saveKey,
  startDeviceAuth,
  usageLoading
} from './providers';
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
  setActivePlace,
  setActiveThread,
  setActiveWorkspace,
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
  setAppMode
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
