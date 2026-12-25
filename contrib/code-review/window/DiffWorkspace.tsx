import { useCallback, useMemo, useRef, useState } from 'preact/hooks';
import { ipcErrorMessage, notice } from '../../../src/feature-api/renderer';
import type { CommentThread, LoadedReview, PrivateNote } from '../common/types';
import { copy } from '../copy';
import { AiSummaryCard } from './AiSummaryCard';
import { DiffFileCard } from './DiffFileCard';
import { FileTreePanel } from './FileTreePanel';
import { buildFileTree, flattenTreeFiles } from './fileTree';
import { ReviewConfirmDialog } from './ReviewConfirmDialog';
import { scrollToFile, scrollToFinding } from './scrollTargets';
import { activeReview, diffScrollRoot, reviewApi, reviewConfig } from './state';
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

  const latestRun = review.latestRun;

  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <WorkspaceHeader review={review} totals={totals} layout={layout} showPrivateNotes={showPrivateNotes} onReview={() => setIsConfirmOpen(true)} />

      <div class="flex min-h-0 flex-1 overflow-hidden">
        <FileTreePanel
          files={review.files}
          viewedPaths={viewedPaths}
          threads={review.threads}
          findings={showPrivateNotes ? findings : NO_FINDINGS}
          onSelectFile={scrollToFile}
          onSelectFinding={scrollToFinding}
        />

        {/* No padding on top: a file header sticks to the top edge, and padding would leave a gap above it. */}
        <div
          ref={(element) => {
            scrollAreaRef.current = element;
            diffScrollRoot.value = element;
          }}
          class="scroll-y min-w-0 flex-1 px-4 pb-4"
        >
          <div class="space-y-4 pt-4">
            {showPrivateNotes && latestRun && <AiSummaryCard key={latestRun.id} run={latestRun} findings={findings} onSelectFinding={scrollToFinding} />}

            {review.files.length === 0 ? (
              <div class="rounded-xl border border-dashed bg-card py-12 text-center text-xs text-muted-foreground">{copy.diff.emptyDiff}</div>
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

      <ReviewConfirmDialog
        open={isConfirmOpen}
        review={review}
        onClose={() => setIsConfirmOpen(false)}
        onConfirm={(options) => void handleStartReview(options)}
      />
    </div>
  );
}
