/**
 * What the window half of a feature may use from the core. This file only re-exports, so the core can move any of it as long as it
 * keeps these names. The parts in `@/components/ui/` are open as they are. A feature imports from here and from nowhere else in
 * `src/`, unless its manifest declares capabilities. Add to it deliberately, one name at a time.
 */

// Describing a feature.
export {
  previewFor,
  type FeatureArtifactType,
  type FeaturePage,
  type FeatureSettings,
  type FeatureTab,
  type FeatureToggle,
  type GitProviderView,
  type RendererFeature,
  type ToolView,
  type ToolViewProps,
  type ToolWords
} from '@mempengy/ui/contrib-host/types';

// Talking to the main half.
export { contribClient, localContribClient, onContribEvent, featureSettings } from '@mempengy/ui/contrib-host/client';

// Tabs.
export type { BodyProps, RunInfo, TabInfo } from '@mempengy/ui/components/rightpane/tab-def';
export { openTab } from '@mempengy/ui/tabs';
export type { ContribTab } from '@mempengy/ui/tabs';

// Drawing.
export { cn } from '@mempengy/ui/lib/utils';

// What the browser uses.
export { submitMessage } from '@mempengy/ui/agent';
export { placeOf, scopeIdForOwner } from '@mempengy/shared/place-id';
export { useSettingsScope } from '@mempengy/ui/state/settings-scope';
export { api, currentPlace, invokeAtPlace } from '@mempengy/ui/api';
export { places } from '@mempengy/ui/state/library';
export { fillChatSlots } from '@mempengy/ui/chat-slots';
export type { WorkedView } from '@mempengy/ui/chat-slots';
export { PreviewCard } from '@mempengy/ui/components/chat/PreviewCard';
export { useLiveStream } from '@mempengy/ui/components/chat/use-live-stream';
export { renderSurface, supportsNativeCapture } from '@mempengy/ui/surface';
export type { RenderSurface } from '@mempengy/ui/surface';
export { stream } from '@mempengy/ui/dev/fake-stream';
export { dragging, headerCollapsedPl, isPaneShown, menusOverNativeView, overlays, resizeIntent, setPane, sidebarOpen } from '@mempengy/ui/layout';
export { ipcErrorMessage } from '@mempengy/ui/lib/errors';
export { useIsPaneFocused, usePaneContext, usePaneId, usePaneThread, usePaneThreadId } from '@mempengy/ui/pane-context';
export { appPage, notice, settings } from '@mempengy/ui/state';
export { isThreadDragging, paneFor } from '@mempengy/ui/state/pane-workspace';
export { frameKey, lastFrames } from '@mempengy/ui/state/previews';
export { activateTab, closeTabEverywhere, layoutOf, patchTab } from '@mempengy/ui/tabs';

// What the office uses.
export { ClaimNote } from '@mempengy/ui/actors/ClaimNote';
export { ArtifactMeta } from '@mempengy/ui/components/ArtifactMeta';
export { DownloadMenu } from '@mempengy/ui/components/artifact-editor/DownloadMenu';
export { CommentDraft } from '@mempengy/ui/components/comments/CommentDraft';
export { MentionField } from '@mempengy/ui/components/comments/MentionField';
export { CommentThread } from '@mempengy/ui/components/comments/CommentThread';
export type { ThreadGroups } from '@mempengy/ui/components/comments/CommentsPanel';
export { OpenCommentCount } from '@mempengy/ui/components/comments/OpenCommentCount';
export { addComment } from '@mempengy/ui/components/comments/add-comment';
export type { CommentsStore } from '@mempengy/ui/components/comments/store';
export { CommentsPanel } from '@mempengy/ui/components/doc-comments';
export { downloadPdf, save } from '@mempengy/ui/components/downloads';
export { MARK_MS, artifactTick, flushEditors, onDocSaved, onFlushEditors, tellDocSaved } from '@mempengy/ui/components/editor-state';
export { useCommentsStore, usePaneDom, usePaneFeature, usePaneView } from '@mempengy/ui/components/pane-view';
export { useDocs } from '@mempengy/ui/docs';
export { personaName } from '@mempengy/ui/state';
export type { RequestWords } from '@mempengy/ui/components/chat/approval-words';

// What code review uses.
export { activeProject, hasRepositoryProjects, openPlugins, pickProjectFolder, pluginSection, sourceName, sourceOf, workspaceTree } from '@mempengy/ui/state';
export { GitAuthModal, type GitAuthModalProps } from '@mempengy/ui/components/git/GitAuthModal';
export { GitServerIcon } from '@mempengy/ui/components/git/GitServerIcon';
export { onGitHostingEvent } from '@mempengy/ui/components/git/git-events';
export { gitProviderView } from '@mempengy/ui/contrib-host/registry';
export { Mark, Waiting } from '@mempengy/themes/active-visuals';

// What the a2ui uses.
export { SaveNotice } from '@mempengy/ui/components/SaveNotice';
export { HistoryDownloadActions } from '@mempengy/ui/components/rightpane/HistoryDownloadActions';
export { useArtifactSession } from '@mempengy/ui/components/use-artifact-session';
export { VersionHistory } from '@mempengy/ui/components/version-history';

// What the computer uses.
export { decideThread, stopRun } from '@mempengy/ui/agent';
export type { ApprovalSlotProps } from '@mempengy/ui/chat-slots';
export { Dot } from '@mempengy/ui/components/settings/shared';

// What the flow uses.
export type { ArtifactSession } from '@mempengy/ui/components/artifact-session';

// What the html uses.

// What the huddle uses.
export { MemberAvatar } from '@mempengy/ui/actors/MemberAvatar';
export { ProfilePopover, profileForActor, profileForName } from '@mempengy/ui/actors/ProfilePopover';
export { ReplyingRow } from '@mempengy/ui/actors/ReplyingRow';
export { HAT_COLORS, colorOf } from '@mempengy/ui/actors/colors';
export { PERSONA_COLOR, agentLook, initialsOf, personaLook } from '@mempengy/ui/actors/looks';
export { ensureLoaded, loadedStateOf, sendThreadMessage, stateOf, statusOf, stopThread } from '@mempengy/ui/agent';
export type { ChatSlots, Look, MentionEntry, Profile, ReplyQuoteInfo, RowMarks } from '@mempengy/ui/chat-slots';
export { ArtifactLink } from '@mempengy/ui/components/ArtifactLink';
export { Markdown, revealed } from '@mempengy/ui/components/Markdown';
export { ModelSelect } from '@mempengy/ui/components/ModelSelect';
export { Blocks } from '@mempengy/ui/components/chat/Blocks';
export { QuoteButton, ReplyQuote, revealInTranscript } from '@mempengy/ui/components/chat/ReplyQuote';
export { ReportCard, RunTrace } from '@mempengy/ui/components/chat/RunTrace';
export { ThinkingRow } from '@mempengy/ui/components/chat/ThinkingRow';
export { WorkingRow } from '@mempengy/ui/components/chat/WorkingRow';
export { AskPanel } from '@mempengy/ui/components/chat/ask-panel';
export type { PanelAnswer } from '@mempengy/ui/components/chat/ask-panel';
export { ContextMeter } from '@mempengy/ui/components/chat/composer-parts';
export { draftLabel, draftOf } from '@mempengy/ui/components/chat/draft-words';
export { useCanAnimate, useEnter } from '@mempengy/ui/components/chat/enter';
export { tokens } from '@mempengy/ui/components/settings/advanced';
export { words } from '@mempengy/ui/dev/fake-stream';
export { isGroupable } from '@mempengy/ui/groups';
export type { Item } from '@mempengy/ui/groups';
export { usePaneMode, usePaneNewChat } from '@mempengy/ui/pane-context';
export { splitQuotes } from '@mempengy/ui/quotes';
export { activeId, changeNewChat, focusedNewChat, materializeDraftThread, refreshThreads, selectThread, setChatMode, updateSettings } from '@mempengy/ui/state';
export { guarded } from '@mempengy/ui/state/notice';
export { modelStatus } from '@mempengy/ui/tool-drafts';

// What the worker uses.
export { TaskGroup, TaskListRow } from '@mempengy/ui/components/rightpane/task-list-parts';

// What a settings page uses.
export { ConfirmRemove, errText } from '@mempengy/ui/components/settings/shared';
export { ago } from '@mempengy/ui/state/time';
