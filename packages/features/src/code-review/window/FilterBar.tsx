import { RefreshCw, Search, X } from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { cn } from '@mempengy/feature-api/renderer';
import { Button } from '@mempengy/ui/components/ui/button';
import { copy } from '@mempengy/shared/features/code-review/copy';
import type { PullFilter } from './remotePulls';
import { SegmentedControl } from './SegmentedControl';

export const FILTERS = [
  { value: 'review_requested', label: copy.remote.filters.reviewRequested },
  { value: 'authored', label: copy.remote.filters.authored },
  { value: 'open', label: copy.remote.filters.open }
] as const;

export function FilterBar({
  filter,
  onFilter,
  onRefresh,
  searchQuery,
  onSearchQuery,
  children
}: {
  filter: PullFilter;
  onFilter: (filter: PullFilter) => void;
  onRefresh: () => void;
  searchQuery: string;
  onSearchQuery: (query: string) => void;
  children?: ComponentChildren;
}) {
  const [isSpinning, setIsSpinning] = useState(false);

  const handleRefresh = () => {
    setIsSpinning(true);
    onRefresh();
    setTimeout(() => setIsSpinning(false), 550);
  };

  return (
    <div class="flex flex-wrap items-center gap-2">
      {children}
      <SegmentedControl value={filter} options={FILTERS} onChange={onFilter} label={copy.home.filterLabel} />
      <span class="flex-1" />
      <label class="flex h-8 w-52 min-w-0 items-center gap-1.5 rounded-lg border bg-card px-2.5 text-[13px] text-muted-foreground transition-colors focus-within:border-foreground/25">
        <Search size={13} class="shrink-0" />
        <input
          type="text"
          value={searchQuery}
          onInput={(e) => onSearchQuery((e.currentTarget as HTMLInputElement).value)}
          placeholder={copy.home.searchPulls}
          aria-label={copy.home.searchPulls}
          class="min-w-0 flex-1 bg-transparent text-foreground caret-primary outline-none placeholder:text-muted-foreground/65"
        />
        {searchQuery && (
          <button
            type="button"
            aria-label={copy.home.clearSearch}
            onClick={() => onSearchQuery('')}
            class="grid size-4 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X size={11} />
          </button>
        )}
      </label>
      <Button variant="ghost" size="icon" class="size-8" aria-label={copy.home.refresh} title={copy.home.refresh} onClick={handleRefresh}>
        <RefreshCw size={14} class={cn('transition-transform duration-500 ease-[var(--ease)]', isSpinning && 'rotate-[360deg]')} />
      </Button>
    </div>
  );
}
