import { folderName } from './codeFolders';
import { ArrowLeft, ChevronRight, Columns2, GitMerge, GitPullRequest, PanelLeft, Rows2, Search, SlidersHorizontal } from 'lucide-react';
import { cn, gitProviderView, headerCollapsedPl, personaName, sidebarOpen } from '@mempengy/feature-api/renderer';
import { Badge } from '@mempengy/ui/components/ui/badge';
import { Button } from '@mempengy/ui/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@mempengy/ui/components/ui/popover';
import { Switch } from '@mempengy/ui/components/ui/switch';
import { Tip } from '@mempengy/ui/components/ui/tooltip';
import type { DiffLayout, LoadedReview } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { openDiffSearch } from './diffSearch';
import { openReview } from './openReview';
import { ProgressPill } from './ProgressPill';
import { ReviewWithAiButton } from './ReviewWithAiButton';
import { activeReview, reviewConfig, updateReviewPreferences } from './state';

function repositoryLabel(review: LoadedReview): string {
  if (review.session.repoSlug) {
    return review.session.repoSlug;
  }

  return folderName(review.session.repoPath ?? '');
}

function LayoutToggle({ layout }: { layout: DiffLayout }) {
  const options = [
    { value: 'unified', label: copy.diff.unifiedTip, Icon: Rows2 },
    { value: 'split', label: copy.diff.splitTip, Icon: Columns2 }
  ] as const;

  return (
    <div className="inline-flex shrink-0 rounded-md bg-secondary p-0.5" role="group" aria-label={copy.diff.layout}>
      {options.map(({ value, label, Icon }) => {
        const isActive = layout === value;

        return (
          <Tip key={value} label={label}>
            <button
              type="button"
              aria-pressed={isActive}
              onClick={() => void updateReviewPreferences({ diffLayout: value })}
              className={cn(
                'grid size-6 place-items-center rounded transition-[background-color,color,box-shadow,transform] duration-150 ease-[var(--ease)] active:scale-95',
                isActive ? 'bg-background text-foreground shadow-card' : 'text-muted-foreground hover:text-foreground'
              )}
            >
              <Icon size={13} />
            </button>
          </Tip>
        );
      })}
    </div>
  );
}

/** The title-bar row of a review: where you are, how big it is, how it is shown, and the button that starts an AI review. */
export function WorkspaceHeader({
  review,
  totals,
  layout,
  showPrivateNotes,
  isFileTreeOpen,
  onToggleFileTree,
  hasRun,
  onReview
}: {
  review: LoadedReview;
  totals: { additions: number; deletions: number };
  layout: DiffLayout;
  showPrivateNotes: boolean;
  isFileTreeOpen: boolean;
  onToggleFileTree: () => void;
  hasRun: boolean;
  onReview: () => void;
}) {
  const close = () => (activeReview.value = null);

  return (
    <header
      className="drag flex h-12 shrink-0 items-center gap-2 border-b bg-background pr-3"
      style={{ paddingLeft: sidebarOpen.value ? 12 : headerCollapsedPl() }}
    >
      <Tip label={copy.diff.allReviews}>
        <Button variant="ghost" size="icon" aria-label={copy.diff.allReviews} onClick={close}>
          <ArrowLeft size={14} />
        </Button>
      </Tip>
      <Tip label={copy.diff.toggleFileTree}>
        <Button
          variant="ghost"
          size="icon"
          aria-label={copy.diff.toggleFileTree}
          aria-pressed={isFileTreeOpen}
          onClick={onToggleFileTree}
          className={cn('hidden lg:inline-flex', isFileTreeOpen && 'bg-accent/70 text-foreground')}
        >
          <PanelLeft size={14} />
        </Button>
      </Tip>
      <nav className="flex min-w-0 items-center gap-1.5 text-[13px]" aria-label={copy.diff.breadcrumb}>
        <button type="button" className="shrink-0 text-muted-foreground transition-colors hover:text-foreground" onClick={close}>
          {copy.diff.reviews}
        </button>
        {repositoryLabel(review) && (
          <>
            <ChevronRight size={12} className="shrink-0 text-muted-foreground/60" />
            <span className="truncate text-muted-foreground">{repositoryLabel(review)}</span>
          </>
        )}
        <ChevronRight size={12} className="shrink-0 text-muted-foreground/60" />
        <h2 className="truncate text-[13px] font-semibold">{review.session.title}</h2>
        {review.remoteState && (
          <Badge variant={review.remoteState === 'merged' ? 'muted' : 'success'} className="shrink-0 gap-1 text-[11px] font-medium">
            {review.remoteState === 'merged' ? <GitMerge size={11} /> : <GitPullRequest size={11} />}
            {review.remoteState === 'merged' ? copy.diff.remoteStateMerged : copy.diff.remoteStateOpen}
          </Badge>
        )}
      </nav>
      <span className="shrink-0 text-xs tabular-nums text-success">{`+${totals.additions}`}</span>
      <span className="shrink-0 text-xs tabular-nums text-danger">{`−${totals.deletions}`}</span>
      {review.linkedPullHint && (
        <Button
          variant="outline"
          size="xs"
          className="no-drag shrink-0 gap-1"
          onClick={() => {
            const hint = review.linkedPullHint!;
            void openReview({ kind: 'remote', serverId: hint.serverId, slug: hint.slug, number: hint.number });
          }}
        >
          <GitPullRequest size={11} />
          {(() => {
            const hint = review.linkedPullHint!;
            const server = reviewConfig.value?.servers.find((entry) => entry.server.id === hint.serverId)?.server;
            const view = server ? gitProviderView(server.providerId) : undefined;
            const prefix = view?.changeRequest ? `${view.changeRequest.short} ` : '#';

            return copy.diff.unpushedPullHint(prefix, hint.number);
          })()}
        </Button>
      )}
      <span className="flex-1" />
      <ProgressPill sessionId={review.session.id} />
      <Tip label={copy.diff.findInDiff}>
        <Button variant="ghost" size="icon" aria-label={copy.diff.findInDiff} onClick={openDiffSearch}>
          <Search size={14} />
        </Button>
      </Tip>
      <LayoutToggle layout={layout} />
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="icon" aria-label={copy.diff.displayTip} title={copy.diff.displayTip}>
            <SlidersHorizontal size={14} />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-56 p-2">
          <div className="px-1.5 pb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{copy.diff.display}</div>
          <div className="flex items-center justify-between gap-3 rounded-md px-1.5 py-1.5 hover:bg-accent/50">
            <span className="text-[13px] text-foreground">{copy.diff.showAiNotesItem(personaName())}</span>
            <Switch
              on={showPrivateNotes}
              label={copy.diff.showAiNotesItem(personaName())}
              onChange={(checked) => void updateReviewPreferences({ showPrivateNotes: checked })}
            />
          </div>
        </PopoverContent>
      </Popover>
      <ReviewWithAiButton hasRun={hasRun} onClick={onReview} />
    </header>
  );
}
