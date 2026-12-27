/**
 * What the window half of a feature may use from the core. This file only re-exports, so the core can move any of it as long as it
 * keeps these names. The parts in `@/components/ui/` are open as they are. A feature imports from here and from nowhere else in
 * `src/`, unless its manifest declares capabilities. Add to it deliberately, one name at a time.
 */

// Describing a feature.
export type {
  FeatureArtifactType,
  FeaturePage,
  FeatureSettings,
  FeatureTab,
  FeatureToggle,
  RendererFeature,
  ToolView,
  ToolViewProps,
  ToolWords
} from '../renderer/src/contrib-host/types';

// Talking to the main half.
export { contribClient, onContribEvent, featureSettings } from '../renderer/src/contrib-host/client';

// Tabs.
export type { BodyProps, RunInfo, TabInfo } from '../renderer/src/components/rightpane/tab-def';
export { openTab } from '../renderer/src/tabs';
export type { ContribTab } from '../renderer/src/tabs';

// Drawing.
export { cn } from '../renderer/src/lib/utils';

// What the browser uses.
export { submitMessage } from '../renderer/src/agent';
export { scopeIdForOwner } from '../shared/place-id';
export { useSettingsScope } from '../renderer/src/state/settings-scope';
export { api, currentPlace } from '../renderer/src/api';
export { fillChatSlots } from '../renderer/src/chat-slots';
export type { WorkedView } from '../renderer/src/chat-slots';
export { PreviewCard } from '../renderer/src/components/chat/PreviewCard';
export { useLiveStream } from '../renderer/src/components/chat/use-live-stream';
export { renderSurface, supportsNativeCapture } from '../renderer/src/surface';
export type { RenderSurface } from '../renderer/src/surface';
export { stream } from '../renderer/src/dev/fake-stream';
export { dragging, headerCollapsedPl, isPaneShown, menusOverNativeView, overlays, resizeIntent, setPane, sidebarOpen } from '../renderer/src/layout';
export { ipcErrorMessage } from '../renderer/src/lib/errors';
export { useIsPaneFocused, usePaneContext, usePaneId, usePaneThread, usePaneThreadId } from '../renderer/src/pane-context';
export { appPage, notice, settings } from '../renderer/src/state';
export { isThreadDragging, paneFor } from '../renderer/src/state/pane-workspace';
export { frameKey, lastFrames } from '../renderer/src/state/previews';
export { activateTab, closeTabEverywhere, layoutOf, patchTab } from '../renderer/src/tabs';

// What the office uses.
export { ClaimNote } from '../renderer/src/actors/ClaimNote';
export { ArtifactMeta } from '../renderer/src/components/ArtifactMeta';
export { DownloadMenu } from '../renderer/src/components/artifact-editor/DownloadMenu';
export { CommentDraft } from '../renderer/src/components/comments/CommentDraft';
export { MentionField } from '../renderer/src/components/comments/MentionField';
export { CommentThread } from '../renderer/src/components/comments/CommentThread';
export type { ThreadGroups } from '../renderer/src/components/comments/CommentsPanel';
export { OpenCommentCount } from '../renderer/src/components/comments/OpenCommentCount';
export { addComment } from '../renderer/src/components/comments/add-comment';
export type { CommentsStore } from '../renderer/src/components/comments/store';
export { CommentsPanel } from '../renderer/src/components/doc-comments';
export { downloadPdf, save } from '../renderer/src/components/downloads';
export { MARK_MS, artifactTick, flushEditors, onDocSaved, onFlushEditors, tellDocSaved } from '../renderer/src/components/editor-state';
export { useCommentsStore, usePaneDom, usePaneFeature, usePaneView } from '../renderer/src/components/pane-view';
export { useDocs } from '../renderer/src/docs';
export { personaName } from '../renderer/src/state';
export type { RequestWords } from '../renderer/src/components/chat/approval-words';

// What code review uses.
export { activeProject, openPlugins, pickProjectFolder, pluginSection, workspaceTree } from '../renderer/src/state';
export { Mark, Waiting } from '../themes/active-visuals';

// What the a2ui uses.
export { SaveNotice } from '../renderer/src/components/SaveNotice';
export { HistoryDownloadActions } from '../renderer/src/components/rightpane/HistoryDownloadActions';
export { useArtifactSession } from '../renderer/src/components/use-artifact-session';
export { VersionHistory } from '../renderer/src/components/version-history';

// What the computer uses.
export { decideThread, stopRun } from '../renderer/src/agent';
export type { ApprovalSlotProps } from '../renderer/src/chat-slots';
export { Dot } from '../renderer/src/components/settings/shared';

// What the flow uses.
export type { ArtifactSession } from '../renderer/src/components/artifact-session';

// What the html uses.

// What the huddle uses.
export { MemberAvatar } from '../renderer/src/actors/MemberAvatar';
export { ProfilePopover, profileForActor, profileForName } from '../renderer/src/actors/ProfilePopover';
export { ReplyingRow } from '../renderer/src/actors/ReplyingRow';
export { HAT_COLORS, colorOf } from '../renderer/src/actors/colors';
export { PERSONA_COLOR, agentLook, initialsOf, personaLook } from '../renderer/src/actors/looks';
export { ensureLoaded, loadedStateOf, sendThreadMessage, stateOf, statusOf, stopThread } from '../renderer/src/agent';
export type { ChatSlots, Look, MentionEntry, Profile, ReplyQuoteInfo, RowMarks } from '../renderer/src/chat-slots';
export { ArtifactLink } from '../renderer/src/components/ArtifactLink';
export { Markdown, revealed } from '../renderer/src/components/Markdown';
export { ModelSelect } from '../renderer/src/components/ModelSelect';
export { Blocks } from '../renderer/src/components/chat/Blocks';
export { QuoteButton, ReplyQuote, revealInTranscript } from '../renderer/src/components/chat/ReplyQuote';
export { ReportCard, RunTrace } from '../renderer/src/components/chat/RunTrace';
export { ThinkingRow } from '../renderer/src/components/chat/ThinkingRow';
export { WorkingRow } from '../renderer/src/components/chat/WorkingRow';
export { AskPanel } from '../renderer/src/components/chat/ask-panel';
export type { PanelAnswer } from '../renderer/src/components/chat/ask-panel';
export { ContextMeter } from '../renderer/src/components/chat/composer-parts';
export { draftLabel, draftOf } from '../renderer/src/components/chat/draft-words';
export { useCanAnimate, useEnter } from '../renderer/src/components/chat/enter';
export { tokens } from '../renderer/src/components/settings/advanced';
export { words } from '../renderer/src/dev/fake-stream';
export { isGroupable } from '../renderer/src/groups';
export type { Item } from '../renderer/src/groups';
export { usePaneMode, usePaneNewChat } from '../renderer/src/pane-context';
export { splitQuotes } from '../renderer/src/quotes';
export {
  activeId,
  changeNewChat,
  focusedNewChat,
  materializeDraftThread,
  refreshThreads,
  selectThread,
  setChatMode,
  updateSettings
} from '../renderer/src/state';
export { guarded } from '../renderer/src/state/notice';
export { modelStatus } from '../renderer/src/tool-drafts';

// What the worker uses.
export { TaskGroup, TaskListRow } from '../renderer/src/components/rightpane/task-list-parts';

// What a settings page uses.
export { ConfirmRemove, errText } from '../renderer/src/components/settings/shared';
export { ago } from '../renderer/src/state/time';
