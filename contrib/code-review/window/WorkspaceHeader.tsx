import { ArrowLeft, ChevronRight, Columns2, Rows2, SlidersHorizontal } from 'lucide-preact';
import { cn, HEADER_COLLAPSED_PL, sidebarOpen } from '../../../src/feature-api/renderer';
import { Button } from '@/components/ui/button';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from '@/components/ui/menu';
import { Tip } from '@/components/ui/tooltip';
import type { DiffLayout, LoadedReview } from '../common/types';
import { copy } from '../copy';
import { ProgressPill } from './ProgressPill';
import { ReviewWithAiButton } from './ReviewWithAiButton';
import { activeReview, updateReviewPreferences } from './state';

function repositoryLabel(review: LoadedReview): string {
  if (review.session.repoSlug) {
    return review.session.repoSlug;
  }

  const folders = (review.session.repoPath ?? '').split('/').filter(Boolean);

  return folders[folders.length - 1] ?? '';
}

function LayoutToggle({ layout }: { layout: DiffLayout }) {
  const options = [
    { value: 'unified', label: copy.diff.unifiedTip, Icon: Rows2 },
    { value: 'split', label: copy.diff.splitTip, Icon: Columns2 }
  ] as const;

  return (
    <div class="inline-flex shrink-0 rounded-md bg-secondary p-0.5" role="group" aria-label={copy.diff.layout}>
      {options.map(({ value, label, Icon }) => (
        <Tip key={value} label={label}>
          <button
            type="button"
            aria-pressed={layout === value}
            onClick={() => void updateReviewPreferences({ diffLayout: value })}
            class={cn(
              'grid size-6 place-items-center rounded',
              layout === value ? 'bg-background text-foreground shadow-card' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <Icon size={13} />
          </button>
        </Tip>
      ))}
    </div>
  );
}

/** The title-bar row of a review: where you are, how big it is, how it is shown, and the button that starts an AI review. */
export function WorkspaceHeader({
  review,
  totals,
  layout,
  showPrivateNotes,
  onReview
}: {
  review: LoadedReview;
  totals: { additions: number; deletions: number };
  layout: DiffLayout;
  showPrivateNotes: boolean;
  onReview: () => void;
}) {
  const close = () => (activeReview.value = null);

  return (
    <header
      class="drag flex h-12 shrink-0 items-center gap-2 border-b bg-background pr-3"
      style={{ paddingLeft: sidebarOpen.value ? 12 : HEADER_COLLAPSED_PL }}
    >
      <Tip label={copy.diff.allReviews}>
        <Button variant="ghost" size="icon" aria-label={copy.diff.allReviews} onClick={close}>
          <ArrowLeft size={14} />
        </Button>
      </Tip>
      <nav class="flex min-w-0 items-center gap-1.5 text-[13px]" aria-label={copy.diff.breadcrumb}>
        <button type="button" class="shrink-0 text-muted-foreground hover:text-foreground" onClick={close}>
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
      <ProgressPill sessionId={review.session.id} />
      <LayoutToggle layout={layout} />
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
      <ReviewWithAiButton onClick={onReview} />
    </header>
  );
}
