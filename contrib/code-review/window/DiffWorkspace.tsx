import { ArrowLeft, Check, Sparkles } from 'lucide-preact';
import { useState } from 'preact/hooks';
import { cn, ipcErrorMessage, ModelSelect, notice } from '../../../src/feature-api/renderer';
import { Button } from '@/components/ui/button';
import type { LoadedReview, PrivateNote } from '../common/types';
import { copy } from '../copy';
import { DiffFileCard } from './DiffFileCard';
import { ReviewConfirmDialog } from './ReviewConfirmDialog';
import { activeReview, liveProgress, reviewApi, reviewConfig, updateReviewPreferences } from './state';

export function DiffWorkspace({ review }: { review: LoadedReview }) {
  const config = reviewConfig.value;
  const layout = config?.diffLayout ?? 'unified';
  const showPrivateNotes = config?.showPrivateNotes ?? true;
  const reviewModel = config?.reviewModel ?? null;
  const progress = liveProgress.value?.sessionId === review.session.id ? liveProgress.value : null;

  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const [isSummaryDismissed, setIsSummaryDismissed] = useState(false);

  const isRemote = review.session.source !== 'git';
  const remoteName = review.session.source === 'github' ? copy.sources.github : review.session.source === 'gitlab' ? copy.sources.gitlab : copy.sources.git;
  const viewedSet = new Set(review.session.viewedFiles);
  const standaloneFindings = review.privateNotes.filter((note) => note.remoteThreadId === null && note.role === 'assistant');

  const scrollToFile = (filePath: string) => {
    document.getElementById(`file-${filePath}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const scrollToNote = (noteId: string) => {
    document.getElementById(`note-${noteId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const handleToggleViewed = async (filePath: string, viewed: boolean) => {
    try {
      const nextViewed = await reviewApi.setFileViewed({ sessionId: review.session.id, filePath, viewed });
      if (activeReview.value && activeReview.value.session.id === review.session.id) {
        activeReview.value = {
          ...activeReview.value,
          session: { ...activeReview.value.session, viewedFiles: nextViewed }
        };
      }
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    }
  };

  const handleStartReview = async (options: { modelRef: string | null; skillIds: string[]; instructions: string }) => {
    setIsConfirmOpen(false);
    setIsSummaryDismissed(false);
    try {
      await reviewApi.startFullDiffReview({
        sessionId: review.session.id,
        modelRef: options.modelRef,
        skillIds: options.skillIds,
        instructions: options.instructions || undefined
      });
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    }
  };

  const progressPct = progress ? Math.max(12, Math.min(95, Math.round(((progress.analyzedFiles + 0.5) / Math.max(1, progress.totalFiles)) * 100))) : 0;

  return (
    <div class="flex min-h-0 flex-1 flex-col">
      {/* Sticky Diff Header */}
      <div class="shrink-0 space-y-2 border-b bg-card px-4 py-3">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex min-w-0 items-center gap-2">
            <Button variant="outline" size="sm" class="h-7 px-2 text-xs" onClick={() => (activeReview.value = null)}>
              <ArrowLeft size={13} />
              {copy.diff.allReviews}
            </Button>
            <span class="shrink-0 rounded-full border bg-secondary px-2.5 py-0.5 text-xs font-medium">{remoteName}</span>
            <h2 class="truncate text-sm font-semibold">{review.session.title}</h2>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            {isRemote && (
              <Button
                variant="outline"
                size="sm"
                class="h-7 border-dashed border-primary/50 bg-primary/5 text-xs text-primary hover:bg-primary/10"
                onClick={() => void updateReviewPreferences({ showPrivateNotes: !showPrivateNotes })}
              >
                {showPrivateNotes ? copy.diff.hideAiNotes : copy.diff.showAiNotes}
              </Button>
            )}

            <div class="inline-flex rounded-md border bg-background p-0.5 text-xs">
              <button
                type="button"
                onClick={() => void updateReviewPreferences({ diffLayout: 'unified' })}
                class={cn('rounded px-2 py-1', layout === 'unified' ? 'bg-accent font-medium text-foreground' : 'text-muted-foreground')}
              >
                {copy.diff.unified}
              </button>
              <button
                type="button"
                onClick={() => void updateReviewPreferences({ diffLayout: 'split' })}
                class={cn('rounded px-2 py-1', layout === 'split' ? 'bg-accent font-medium text-foreground' : 'text-muted-foreground')}
              >
                {copy.diff.split}
              </button>
            </div>

            <div class="hidden sm:block">
              <ModelSelect
                variant="toolbar"
                value={reviewModel}
                onChange={(next) => void updateReviewPreferences({ reviewModel: next })}
                emptyLabel={copy.confirmReview.useAppDefault}
              />
            </div>

            <Button size="sm" class="h-7 text-xs" disabled={Boolean(progress)} onClick={() => setIsConfirmOpen(true)}>
              <Sparkles size={13} />
              {copy.diff.reviewDiff}
            </Button>
          </div>
        </div>

        {/* Visual Legend */}
        {isRemote && (
          <div class="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
            <span class="inline-flex items-center gap-1.5">
              <span class="size-3 rounded-sm border bg-card" />
              <span>{copy.diff.legendSolid(remoteName)}</span>
            </span>
            <span class="inline-flex items-center gap-1.5">
              <span class="size-3 rounded-sm border border-dashed border-primary bg-primary/10" />
              <span>{copy.diff.legendDashed}</span>
            </span>
          </div>
        )}
      </div>

      {/* Body: File Tree + Diff Canvas */}
      <div class="flex min-h-0 flex-1 overflow-hidden">
        {/* Left File Tree */}
        <aside class="scroll-y hidden w-60 shrink-0 flex-col border-r bg-sidebar/60 p-3 lg:flex">
          <div class="mb-2 flex items-center justify-between text-xs font-semibold text-muted-foreground">
            <span>{copy.diff.files(review.files.length)}</span>
            <span>{copy.diff.viewedCount(viewedSet.size, review.files.length)}</span>
          </div>

          <div class="space-y-1 text-xs">
            {review.files.map((file) => {
              const publicCount = review.threads.filter((thread) => thread.filePath === file.path && !thread.isResolved).length;
              const aiCount = showPrivateNotes ? review.privateNotes.filter((note) => note.filePath === file.path && note.role === 'assistant').length : 0;
              const isChecking = progress?.currentFile === file.path;

              return (
                <button
                  key={file.path}
                  type="button"
                  onClick={() => scrollToFile(file.path)}
                  class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent"
                >
                  {isChecking && <span class="size-2 shrink-0 animate-pulse rounded-full bg-primary" />}
                  <span class="truncate flex-1 font-mono text-xs">{file.path}</span>
                  {publicCount > 0 && <span class="rounded border bg-card px-1 text-[11px]">{publicCount}</span>}
                  {aiCount > 0 && <span class="rounded border border-dashed border-primary/50 bg-primary/10 px-1 text-[11px] text-primary">{aiCount}</span>}
                  {viewedSet.has(file.path) && <Check size={12} class="shrink-0 text-success" />}
                </button>
              );
            })}
          </div>
        </aside>

        {/* Diff Scroll Area */}
        <div class="scroll-y min-w-0 flex-1 space-y-5 p-4 md:p-6">
          {/* Live Progress Banner */}
          {progress && (
            <div class="space-y-3 rounded-xl border border-dashed border-primary/50 border-l-[3px] border-l-primary bg-primary/5 p-4">
              <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div class="flex items-center gap-2.5">
                  <span class="size-2.5 shrink-0 animate-pulse rounded-full bg-primary" />
                  <span class="font-semibold">
                    {progress.phase === 'starting'
                      ? copy.progress.starting
                      : progress.phase === 'synthesizing'
                        ? copy.progress.synthesizing
                        : copy.progress.checkingFile(
                            progress.currentFile ?? '',
                            Math.min(progress.analyzedFiles + 1, progress.totalFiles),
                            progress.totalFiles
                          )}
                  </span>
                  <span class="text-muted-foreground">{copy.progress.notesSoFar(progress.findingIds.length)}</span>
                </div>
                <Button variant="outline" size="sm" class="h-7 text-xs" onClick={() => void reviewApi.cancelReviewRun(progress.runId)}>
                  {copy.thread.stop}
                </Button>
              </div>
              <div class="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                <div class="h-full rounded-full bg-primary transition-all duration-300" style={{ width: `${progressPct}%` }} />
              </div>
            </div>
          )}

          {/* Completed Summary Banner */}
          {!progress && showPrivateNotes && !isSummaryDismissed && review.latestRun && review.latestRun.status !== 'running' && (
            <div class="space-y-3 rounded-xl border border-dashed border-primary/50 border-l-[3px] border-l-primary bg-primary/5 p-4">
              <div class="flex items-start justify-between gap-3">
                <div class="flex items-center gap-2.5">
                  <div class="grid size-8 shrink-0 place-items-center rounded-full bg-primary/15 text-primary">
                    <Sparkles size={15} />
                  </div>
                  <div>
                    <div class="flex flex-wrap items-center gap-2">
                      <span class="text-sm font-semibold">{copy.progress.summaryTitle}</span>
                      <span class="rounded-full border border-dashed border-primary/50 bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                        {copy.progress.onlyVisibleToYou}
                      </span>
                    </div>
                    <p class="mt-0.5 text-xs text-muted-foreground">{review.latestRun.summary || copy.progress.noIssues}</p>
                  </div>
                </div>
                <button type="button" onClick={() => setIsSummaryDismissed(true)} class="text-xs text-muted-foreground hover:text-foreground">
                  {copy.progress.close}
                </button>
              </div>

              {standaloneFindings.length > 0 && (
                <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {standaloneFindings.map((note: PrivateNote) => (
                    <button
                      key={note.id}
                      type="button"
                      onClick={() => scrollToNote(note.id)}
                      class={cn(
                        'flex items-start gap-2 rounded-lg border bg-card p-2.5 text-left transition-colors hover:bg-accent/40',
                        note.severity === 'bug' ? 'border-danger/40' : 'border-warning/40'
                      )}
                    >
                      <span
                        class={cn(
                          'shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold',
                          note.severity === 'bug' ? 'bg-danger/15 text-danger' : 'bg-warning/20 text-warning'
                        )}
                      >
                        {note.severity === 'bug' ? copy.thread.bug : copy.thread.idea}
                      </span>
                      <div class="min-w-0">
                        <div class="truncate text-xs font-semibold">{note.shortTitle ?? note.body}</div>
                        <div class="truncate font-mono text-xs text-muted-foreground">{`${note.filePath}:${note.line}`}</div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Diff Files */}
          {review.files.length === 0 ? (
            <div class="rounded-xl border border-dashed bg-card py-12 text-center text-xs text-muted-foreground">{copy.diff.emptyDiff}</div>
          ) : (
            review.files.map((file) => (
              <DiffFileCard
                key={file.path}
                sessionId={review.session.id}
                source={review.session.source}
                file={file}
                layout={layout}
                isViewed={viewedSet.has(file.path)}
                showPrivateNotes={showPrivateNotes}
                threads={review.threads.filter((thread) => thread.filePath === file.path)}
                privateNotes={review.privateNotes.filter((note) => note.filePath === file.path)}
                onToggleViewed={(viewed) => void handleToggleViewed(file.path, viewed)}
              />
            ))
          )}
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
