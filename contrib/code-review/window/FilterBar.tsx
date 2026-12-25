import { RefreshCw } from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import { Button } from '@/components/ui/button';
import { copy } from '../copy';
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
  children
}: {
  filter: PullFilter;
  onFilter: (filter: PullFilter) => void;
  onRefresh: () => void;
  children?: ComponentChildren;
}) {
  return (
    <div class="flex flex-wrap items-center gap-2">
      {children}
      <SegmentedControl value={filter} options={FILTERS} onChange={onFilter} label={copy.home.filterLabel} />
      <span class="flex-1" />
      <Button variant="ghost" size="icon" aria-label={copy.home.refresh} title={copy.home.refresh} onClick={onRefresh}>
        <RefreshCw size={14} />
      </Button>
    </div>
  );
}
