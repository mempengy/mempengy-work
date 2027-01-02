import { RefreshCw, Search, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { cn } from '@mempengy/feature-api/renderer';
import { Button } from '@mempengy/ui/components/ui/button';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { SegmentedControl } from './SegmentedControl';

export const FILTERS = [
  { value: 'review_requested', label: copy.remote.filters.reviewRequested },
  { value: 'authored', label: copy.remote.filters.authored },
  { value: 'open', label: copy.remote.filters.open }
] as const;

export function FilterBar({
  filter,
  options,
  onFilter,
  onRefresh,
  searchQuery,
  onSearchQuery,
  children
}: {
  filter: string;
  options?: ReadonlyArray<{ value: string; label: string }>;
  onFilter: (filter: string) => void;
  onRefresh: () => void;
  searchQuery: string;
  onSearchQuery: (query: string) => void;
  children?: ReactNode;
}) {
  const [isSpinning, setIsSpinning] = useState(false);

  const handleRefresh = () => {
    setIsSpinning(true);
    onRefresh();
    setTimeout(() => setIsSpinning(false), 550);
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {children}
      <SegmentedControl value={filter} options={options ?? FILTERS} onChange={onFilter} label={copy.home.filterLabel} />
      <span className="flex-1" />
      <label className="flex h-8 w-52 min-w-0 items-center gap-1.5 rounded-lg border bg-card px-2.5 text-[13px] text-muted-foreground transition-colors focus-within:border-foreground/25">
        <Search size={13} className="shrink-0" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => onSearchQuery((e.currentTarget as HTMLInputElement).value)}
          placeholder={copy.home.searchPulls}
          aria-label={copy.home.searchPulls}
          className="min-w-0 flex-1 bg-transparent text-foreground caret-primary outline-none placeholder:text-muted-foreground/65"
        />
        {searchQuery && (
          <button
            type="button"
            aria-label={copy.home.clearSearch}
            onClick={() => onSearchQuery('')}
            className="grid size-4 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X size={11} />
          </button>
        )}
      </label>
      <Button variant="ghost" size="icon" className="size-8" aria-label={copy.home.refresh} title={copy.home.refresh} onClick={handleRefresh}>
        <RefreshCw size={14} className={cn('transition-transform duration-500 ease-[var(--ease)]', isSpinning && 'rotate-[360deg]')} />
      </Button>
    </div>
  );
}
