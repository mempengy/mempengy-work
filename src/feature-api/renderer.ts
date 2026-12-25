/**
 * What the window half of a feature may use from the core. This file only re-exports, so the core can move any of it as long as it
 * keeps these names. The parts in `@/components/ui/` are open as they are. A feature imports from here and from nowhere else in
 * `src/`, unless its manifest declares capabilities. Add to it deliberately, one name at a time.
 */

// Describing a feature.
export type {
  FeatureArtifactType,
  FeatureSettings,
  FeatureTab,
  FeatureToggle,
  RendererFeature,
  ToolView,
  ToolViewProps,
  ToolWords
} from '../renderer/src/contrib-host/types';

// Talking to the main half.
export { contribClient, onContribEvent } from '../renderer/src/contrib-host/client';

// Tabs.
export type { BodyProps, RunInfo, TabInfo } from '../renderer/src/components/rightpane/tab-def';
export { openTab } from '../renderer/src/tabs';
export type { ContribTab } from '../renderer/src/tabs';

// Drawing.
export { cn } from '../renderer/src/lib/utils';

// What the browser uses.
export { submitMessage } from '../renderer/src/agent';
export { api } from '../renderer/src/api';
export { fillChatSlots } from '../renderer/src/chat-slots';
export type { WorkedView } from '../renderer/src/chat-slots';
export { PreviewCard } from '../renderer/src/components/chat/PreviewCard';
export { useLiveStream } from '../renderer/src/components/chat/use-live-stream';
export { stream } from '../renderer/src/dev/fake-stream';
export { dragging, isPaneShown, menusOverNativeView, overlays, resizeIntent, setPane } from '../renderer/src/layout';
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
