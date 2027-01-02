import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ipcErrorMessage, notice } from '@mempengy/feature-api/renderer';
import type { CommentThread, LoadedReview, PrivateNote } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { AiSummaryCard } from './AiSummaryCard';
import { DiffFileCard } from './DiffFileCard';
import { DiffFindBar } from './DiffFindBar';
import { openDiffSearch, resetDiffSearch } from './diffSearch';
import { FileTreePanel } from './FileTreePanel';
import { buildFileTree, flattenTreeFiles } from './fileTree';
import { ReviewConfirmDialog } from './ReviewConfirmDialog';
import { scrollToFile, scrollToFinding, scrollToThread } from './scrollTargets';
import { activeReview, closePendingDraftBox, diffScrollRoot, pendingDraftBoxes, removePrivateNotes, reviewApi, reviewConfig } from './state';
import { useGroupedByFile } from './useGroupedByFile';
import { useReviewShortcuts } from './useReviewShortcuts';
import { useScrollSpy } from './useScrollSpy';
import { WorkspaceHeader } from './WorkspaceHeader';

const NO_THREADS: CommentThread[] = [];
const NO_NOTES: PrivateNote[] = [];
const NO_FINDINGS: PrivateNote[] = [];
/** Cards this many from the top draw at once, before the viewport observer has told them where they are. */
const CARDS_DRAWN_AT_ONCE = 3;

async function toggleViewed(sessionId: string, filePath: string, viewed: boolean): Promise<void> {
  try {
    const nextViewed = await reviewApi.setFileViewed({ sessionId, filePath, viewed });
    const current = activeReview.value;
    if (current && current.session.id === sessionId) {
      activeReview.value = { ...current, session: { ...current.session, viewedFiles: nextViewed } };
    }
  } catch (e) {
    notice.value = ipcErrorMessage(e);
  }
}

export function DiffWorkspace({ review }: { review: LoadedReview }) {
  const config = reviewConfig.value;
  const layout = config?.diffLayout ?? 'unified';
  const showPrivateNotes = config?.showPrivateNotes ?? true;
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const [isFileTreeOpen, setIsFileTreeOpen] = useState(true);
  const scrollAreaRef = useRef<HTMLDivElement>(null);

  const viewedPaths = useMemo(() => new Set(review.session.viewedFiles), [review.session.viewedFiles]);
  const orderedFiles = useMemo(() => flattenTreeFiles(buildFileTree(review.files)), [review.files]);
  const threadsByFile = useGroupedByFile(review.threads);
  const notesByFile = useGroupedByFile(review.privateNotes);
  const findings = useMemo(() => {
    const fileOrder = new Map(orderedFiles.map((file, index) => [file.path, index]));

    return review.privateNotes
      .filter((note) => note.remoteThreadId === null && note.parentNoteId === null && note.role === 'assistant')
      .sort((first, second) => (fileOrder.get(first.filePath) ?? 0) - (fileOrder.get(second.filePath) ?? 0) || first.line - second.line);
  }, [review.privateNotes, orderedFiles]);
  const totals = useMemo(
    () =>
      review.files.reduce((sum, file) => ({ additions: sum.additions + file.additions, deletions: sum.deletions + file.deletions }), {
        additions: 0,
        deletions: 0
      }),
    [review.files]
  );

  const sessionId = review.session.id;
  const onToggleViewed = useCallback((filePath: string, viewed: boolean) => void toggleViewed(sessionId, filePath, viewed), [sessionId]);

  useScrollSpy(scrollAreaRef, orderedFiles);
  useReviewShortcuts({ files: orderedFiles, findings, viewedPaths, isBlocked: isConfirmOpen, onToggleViewed });

  useEffect(() => () => resetDiffSearch(), [sessionId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isConfirmOpen) {
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        openDiffSearch();

        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }

      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }

      if (e.key === '[') {
        e.preventDefault();
        setIsFileTreeOpen((previous) => !previous);
      }
    };

    window.addEventListener('keydown', onKeyDown);

    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isConfirmOpen]);

  const handleStartReview = async (options: { modelRef: string | null; skillIds: string[]; instructions: string }) => {
    setIsConfirmOpen(false);
    try {
      await reviewApi.startFullDiffReview({
        sessionId,
        modelRef: options.modelRef,
        skillIds: options.skillIds,
        instructions: options.instructions || undefined
      });
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    }
  };

  const handleDismissAllFindings = useCallback(() => {
    const ids = findings.map((note) => note.id);
    if (ids.length === 0) {
      return;
    }

    const idSet = new Set(ids);
    removePrivateNotes(idSet);
    for (const box of pendingDraftBoxes.value) {
      if (box.fromNoteId && idSet.has(box.fromNoteId)) {
        closePendingDraftBox(box.id);
      }
    }

    for (const noteId of ids) {
      void reviewApi.dismissPrivateNote({ sessionId, noteId });
    }
  }, [findings, sessionId]);

  const latestRun = review.latestRun;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <WorkspaceHeader
        review={review}
        totals={totals}
        layout={layout}
        showPrivateNotes={showPrivateNotes}
        isFileTreeOpen={isFileTreeOpen}
        onToggleFileTree={() => setIsFileTreeOpen((previous) => !previous)}
        hasRun={Boolean(latestRun)}
        onReview={() => setIsConfirmOpen(true)}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <FileTreePanel
          files={review.files}
          viewedPaths={viewedPaths}
          threads={review.threads}
          findings={showPrivateNotes ? findings : NO_FINDINGS}
          isOpen={isFileTreeOpen}
          onSelectFile={scrollToFile}
          onSelectFinding={scrollToFinding}
          onSelectThread={scrollToThread}
          onDismissAllFindings={handleDismissAllFindings}
        />

        <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
          <DiffFindBar files={orderedFiles} />
          {/* No padding on top: a file header sticks to the top edge, and padding would leave a gap above it. */}
          <div
            ref={(element) => {
              scrollAreaRef.current = element;
              diffScrollRoot.value = element;
            }}
            className="scroll-y min-w-0 flex-1 px-4 pb-4"
          >
            <div className="space-y-4 pt-4">
              {showPrivateNotes && latestRun && <AiSummaryCard key={latestRun.id} run={latestRun} findings={findings} onSelectFinding={scrollToFinding} />}

              {review.files.length === 0 ? (
                <div className="rounded-xl border border-dashed bg-card py-12 text-center text-xs text-muted-foreground">{copy.diff.emptyDiff}</div>
              ) : (
                orderedFiles.map((file, index) => (
                  <DiffFileCard
                    key={file.path}
                    sessionId={sessionId}
                    source={review.session.source}
                    file={file}
                    layout={layout}
                    isViewed={viewedPaths.has(file.path)}
                    showPrivateNotes={showPrivateNotes}
                    threads={threadsByFile.get(file.path) ?? NO_THREADS}
                    privateNotes={notesByFile.get(file.path) ?? NO_NOTES}
                    startsNear={index < CARDS_DRAWN_AT_ONCE}
                    onToggleViewed={onToggleViewed}
                  />
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      <ReviewConfirmDialog
        open={isConfirmOpen}
        review={review}
        onClose={() => setIsConfirmOpen(false)}
        onConfirm={(options) => void handleStartReview(options)}
      />
    </div>
  );
}
