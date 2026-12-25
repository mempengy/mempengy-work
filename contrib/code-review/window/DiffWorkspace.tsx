import { ArrowLeft, ChevronDown, ChevronRight, Columns2, Loader2, Rows2, SlidersHorizontal, Sparkles } from 'lucide-preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { cn, HEADER_COLLAPSED_PL, ipcErrorMessage, notice, sidebarOpen } from '../../../src/feature-api/renderer';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from '@/components/ui/menu';
import { Tip } from '@/components/ui/tooltip';
import type { LoadedReview, PrivateNote } from '../common/types';
import { copy } from '../copy';
import { DiffFileCard } from './DiffFileCard';
import { FileTreePanel } from './FileTreePanel';
import { buildFileTree, flattenTreeFiles } from './fileTree';
import { ReviewConfirmDialog } from './ReviewConfirmDialog';
import { activeReview, liveProgress, requestFileReveal, reviewApi, reviewConfig, updateReviewPreferences } from './state';

function repositoryLabel(review: LoadedReview): string {
  if (review.session.repoSlug) {
    return review.session.repoSlug;
  }

  const folders = (review.session.repoPath ?? '').split('/').filter(Boolean);

  return folders[folders.length - 1] ?? '';
}

function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element) {
    return false;
  }

  return element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.tagName === 'SELECT' || element.isContentEditable;
}

export function DiffWorkspace({ review }: { review: LoadedReview }) {
  const config = reviewConfig.value;
  const layout = config?.diffLayout ?? 'unified';
  const showPrivateNotes = config?.showPrivateNotes ?? true;
  const progress = liveProgress.value?.sessionId === review.session.id ? liveProgress.value : null;

  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const [isSummaryOpen, setIsSummaryOpen] = useState(true);
  const [activeFilePath, setActiveFilePath] = useState<string | null>(review.files[0]?.path ?? null);
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const findingCursorRef = useRef(-1);

  const viewedPaths = useMemo(() => new Set(review.session.viewedFiles), [review.session.viewedFiles]);
  const orderedFiles = useMemo(() => flattenTreeFiles(buildFileTree(review.files)), [review.files]);
  const findings = useMemo(() => {
    const fileOrder = new Map(orderedFiles.map((file, index) => [file.path, index]));

    return review.privateNotes
      .filter((note) => note.remoteThreadId === null && note.role === 'assistant')
      .sort((first, second) => (fileOrder.get(first.filePath) ?? 0) - (fileOrder.get(second.filePath) ?? 0) || first.line - second.line);
  }, [review.privateNotes, orderedFiles]);
  const bugCount = findings.filter((note) => note.severity === 'bug').length;
  const totals = useMemo(
    () =>
      review.files.reduce((sum, file) => ({ additions: sum.additions + file.additions, deletions: sum.deletions + file.deletions }), {
        additions: 0,
        deletions: 0
      }),
    [review.files]
  );

  const scrollToFile = (filePath: string) => {
    setActiveFilePath(filePath);
    requestFileReveal(filePath);
    // Wait a beat so a collapsed card has opened before the browser measures where to scroll.
    setTimeout(() => document.getElementById(`file-${filePath}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30);
  };

  const scrollToFinding = (note: PrivateNote) => {
    setActiveFilePath(note.filePath);
    requestFileReveal(note.filePath);
    setTimeout(() => {
      const target = document.getElementById(`note-${note.id}`) ?? document.getElementById(`file-${note.filePath}`);
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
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
    setIsSummaryOpen(true);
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

  // Keep the side panel's highlighted file in step with what is under the top edge of the diff.
  useEffect(() => {
    const area = scrollAreaRef.current;
    if (!area) {
      return;
    }

    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const top = area.getBoundingClientRect().top;
        const current = orderedFiles.find((file) => {
          const card = document.getElementById(`file-${file.path}`);

          return card ? card.getBoundingClientRect().bottom > top + 48 : false;
        });
        if (current) {
          setActiveFilePath(current.path);
        }
      });
    };

    area.addEventListener('scroll', onScroll, { passive: true });

    return () => {
      cancelAnimationFrame(frame);
      area.removeEventListener('scroll', onScroll);
    };
  }, [orderedFiles]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target) || isConfirmOpen) {
        return;
      }

      const currentIndex = orderedFiles.findIndex((file) => file.path === activeFilePath);
      if (e.key === 'j' || e.key === 'k') {
        const nextFile = orderedFiles[Math.min(orderedFiles.length - 1, Math.max(0, currentIndex + (e.key === 'j' ? 1 : -1)))];
        if (nextFile) {
          e.preventDefault();
          scrollToFile(nextFile.path);
        }
      } else if (e.key === 'n' && findings.length > 0) {
        e.preventDefault();
        findingCursorRef.current = (findingCursorRef.current + 1) % findings.length;
        scrollToFinding(findings[findingCursorRef.current]);
      } else if (e.key === 'v' && activeFilePath) {
        e.preventDefault();
        void handleToggleViewed(activeFilePath, !viewedPaths.has(activeFilePath));
      }
    };

    window.addEventListener('keydown', onKeyDown);

    return () => window.removeEventListener('keydown', onKeyDown);
    // oxlint-disable-next-line react/exhaustive-deps
  }, [orderedFiles, activeFilePath, findings, viewedPaths, isConfirmOpen]);

  const progressPercent = progress ? Math.max(8, Math.min(95, Math.round(((progress.analyzedFiles + 0.5) / Math.max(1, progress.totalFiles)) * 100))) : 0;
  const latestRun = review.latestRun;
  const isSummaryVisible = !progress && showPrivateNotes && latestRun !== null && latestRun.status !== 'running';

  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <header
        class="drag flex h-12 shrink-0 items-center gap-2 border-b bg-background pr-3"
        style={{ paddingLeft: sidebarOpen.value ? 12 : HEADER_COLLAPSED_PL }}
      >
        <Tip label={copy.diff.allReviews}>
          <Button variant="ghost" size="icon" aria-label={copy.diff.allReviews} onClick={() => (activeReview.value = null)}>
            <ArrowLeft size={14} />
          </Button>
        </Tip>
        <nav class="flex min-w-0 items-center gap-1.5 text-[13px]" aria-label={copy.diff.breadcrumb}>
          <button type="button" class="shrink-0 text-muted-foreground hover:text-foreground" onClick={() => (activeReview.value = null)}>
            {copy.diff.reviews}
          </button>
          {repositoryLabel(review) && (
            <>
              <ChevronRight size={12} class="shrink-0 text-muted-foreground/60" />
              <span class="truncate text-muted-foreground">{repositoryLabel(review)}</span>
            </>
          )}
          <ChevronRight size={12} class="shrink-0 text-muted-foreground/60" />
          <h2 class="truncate font-mono text-[12.5px] font-semibold">{review.session.title}</h2>
        </nav>
        <span class="shrink-0 font-mono text-xs text-success">{`+${totals.additions}`}</span>
        <span class="shrink-0 font-mono text-xs text-danger">{`−${totals.deletions}`}</span>

        <span class="flex-1" />

        {progress && (
          <div class="flex h-7 shrink-0 items-center gap-2 rounded-md bg-secondary pl-2.5 pr-1 text-xs">
            <Loader2 size={13} class="animate-spin text-primary" />
            <span>
              {progress.phase === 'synthesizing'
                ? copy.progress.synthesizing
                : copy.diff.reviewingProgress(Math.min(progress.analyzedFiles + 1, progress.totalFiles), progress.totalFiles)}
            </span>
            <div class="h-1 w-16 overflow-hidden rounded-full bg-border">
              <div class="h-full rounded-full bg-primary transition-all duration-300" style={{ width: `${progressPercent}%` }} />
            </div>
            {progress.findingIds.length > 0 && (
              <Badge variant="danger" shape="count">
                {progress.findingIds.length}
              </Badge>
            )}
            <Button variant="ghost" size="xs" onClick={() => void reviewApi.cancelReviewRun(progress.runId)}>
              {copy.thread.stop}
            </Button>
          </div>
        )}

        <div class="inline-flex shrink-0 rounded-md bg-secondary p-0.5" role="group" aria-label={copy.diff.layout}>
          <Tip label={copy.diff.unifiedTip}>
            <button
              type="button"
              aria-pressed={layout === 'unified'}
              onClick={() => void updateReviewPreferences({ diffLayout: 'unified' })}
              class={cn(
                'grid size-6 place-items-center rounded',
                layout === 'unified' ? 'bg-background text-foreground shadow-card' : 'text-muted-foreground hover:text-foreground'
              )}
            >
              <Rows2 size={13} />
            </button>
          </Tip>
          <Tip label={copy.diff.splitTip}>
            <button
              type="button"
              aria-pressed={layout === 'split'}
              onClick={() => void updateReviewPreferences({ diffLayout: 'split' })}
              class={cn(
                'grid size-6 place-items-center rounded',
                layout === 'split' ? 'bg-background text-foreground shadow-card' : 'text-muted-foreground hover:text-foreground'
              )}
            >
              <Columns2 size={13} />
            </button>
          </Tip>
        </div>

        <Menu>
          <MenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={copy.diff.displayTip} title={copy.diff.displayTip}>
              <SlidersHorizontal size={14} />
            </Button>
          </MenuTrigger>
          <MenuContent align="end">
            <MenuLabel>{copy.diff.display}</MenuLabel>
            <MenuItem onSelect={() => void updateReviewPreferences({ showPrivateNotes: !showPrivateNotes })}>
              <span class="flex-1">{copy.diff.showAiNotesItem}</span>
              <span class={cn('size-3.5 rounded-sm border', showPrivateNotes ? 'border-foreground bg-foreground' : 'bg-background')} />
            </MenuItem>
          </MenuContent>
        </Menu>

        <Button size="sm" disabled={Boolean(progress)} onClick={() => setIsConfirmOpen(true)}>
          <Sparkles size={13} />
          {copy.diff.reviewWithAi}
        </Button>
      </header>

      <div class="flex min-h-0 flex-1 overflow-hidden">
        <FileTreePanel
          files={review.files}
          viewedPaths={viewedPaths}
          activeFilePath={activeFilePath}
          threads={review.threads}
          findings={showPrivateNotes ? findings : []}
          checkingFilePath={progress?.currentFile ?? null}
          onSelectFile={scrollToFile}
          onSelectFinding={scrollToFinding}
        />

        <div ref={scrollAreaRef} class="scroll-y min-w-0 flex-1 space-y-4 p-4">
          {isSummaryVisible && latestRun && (
            <Collapsible open={isSummaryOpen} onOpenChange={setIsSummaryOpen} class="overflow-clip rounded-xl border bg-card shadow-card">
              <div class="flex items-center gap-2 px-3 py-2.5">
                <Sparkles size={15} class="shrink-0 text-primary" />
                <span class="text-[13px] font-semibold">{copy.diff.aiSummary}</span>
                {latestRun.status === 'cancelled' && <Badge variant="muted">{copy.diff.runStopped}</Badge>}
                {latestRun.status === 'error' && <Badge variant="danger">{copy.diff.runFailed}</Badge>}
                {findings.length > 0 && (
                  <Badge variant={bugCount > 0 ? 'danger' : 'warning'}>{copy.diff.findingCount(bugCount, findings.length - bugCount)}</Badge>
                )}
                <span class="flex-1" />
                <Badge variant="muted" shape="pill">
                  {copy.diff.privateToYou}
                </Badge>
                <CollapsibleTrigger asChild>
                  <Button variant="ghost" size="icon" aria-label={isSummaryOpen ? copy.diff.collapse : copy.diff.expand}>
                    <ChevronDown size={14} class={cn('transition-transform', !isSummaryOpen && '-rotate-90')} />
                  </Button>
                </CollapsibleTrigger>
              </div>
              <CollapsibleContent>
                <p class="px-3 pb-3 pl-9 text-[13px] leading-relaxed text-foreground/80">{latestRun.summary || copy.progress.noIssues}</p>
                {findings.map((note) => (
                  <button
                    key={note.id}
                    type="button"
                    onClick={() => scrollToFinding(note)}
                    class="flex w-full items-center gap-2 border-t px-3 py-2 pl-9 text-left text-[13px] transition-colors hover:bg-accent/50"
                  >
                    <Badge variant={note.severity === 'bug' ? 'danger' : 'warning'}>{note.severity === 'bug' ? copy.thread.bug : copy.thread.idea}</Badge>
                    <span class="min-w-0 flex-1 truncate font-medium">{note.shortTitle ?? note.body}</span>
                    <span class="shrink-0 font-mono text-xs text-muted-foreground">{`${note.filePath.split('/').pop()}:${note.line}`}</span>
                  </button>
                ))}
              </CollapsibleContent>
            </Collapsible>
          )}

          {review.files.length === 0 ? (
            <div class="rounded-xl border border-dashed bg-card py-12 text-center text-xs text-muted-foreground">{copy.diff.emptyDiff}</div>
          ) : (
            orderedFiles.map((file) => (
              <DiffFileCard
                key={file.path}
                sessionId={review.session.id}
                source={review.session.source}
                file={file}
                layout={layout}
                isViewed={viewedPaths.has(file.path)}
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
