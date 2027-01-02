import { ChevronDown, ChevronUp } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { gitProviderView, Mark } from '@mempengy/feature-api/renderer';
import { Card } from '@mempengy/ui/components/ui/card';
import { copy } from '@mempengy/shared/features/code-review/copy';
import type { InboxItem } from './openReview';
import { PullRow } from './PullRow';

const PAGE_SIZE = 5;

function SkeletonRow() {
  return (
    <div className="flex items-center gap-3 px-4 py-3.5" aria-hidden="true">
      <div className="size-4 shrink-0 animate-pulse rounded-full bg-muted" />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="h-3.5 w-2/3 animate-pulse rounded bg-muted" />
        <div className="h-3 w-2/5 animate-pulse rounded bg-muted/70" />
      </div>
      <div className="h-5 w-10 shrink-0 animate-pulse rounded-full bg-muted/70" />
    </div>
  );
}

function matchesQuery(item: InboxItem, needle: string): boolean {
  const numberLabel = (gitProviderView(item.providerId)?.changeRequest?.numbered(item.number) ?? `#${item.number}`).toLowerCase();

  return (
    item.title.toLowerCase().includes(needle) ||
    item.repoSlug.toLowerCase().includes(needle) ||
    item.author.toLowerCase().includes(needle) ||
    numberLabel.includes(needle) ||
    String(item.number).includes(needle)
  );
}

export function PullList({
  items,
  isLoading,
  emptyText,
  showSource,
  searchQuery = '',
  onOpen
}: {
  items: InboxItem[];
  isLoading: boolean;
  emptyText: string;
  showSource: boolean;
  searchQuery?: string;
  onOpen: (item: InboxItem) => void;
}) {
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const needle = searchQuery.trim().toLowerCase();

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [needle, items.length]);

  const filtered = useMemo(() => (needle ? items.filter((item) => matchesQuery(item, needle)) : items), [items, needle]);

  if (isLoading && items.length === 0) {
    return (
      <Card className="divide-y overflow-clip" role="status" aria-busy="true">
        <SkeletonRow />
        <SkeletonRow />
        <SkeletonRow />
      </Card>
    );
  }

  if (filtered.length === 0) {
    return (
      <Card className="flex flex-col items-center gap-2.5 bg-card/60 px-6 py-9 text-center">
        <Mark size={30} blink={false} />
        <p className="text-[13px] text-muted-foreground">{needle ? copy.home.noPullMatch : emptyText}</p>
      </Card>
    );
  }

  const visibleItems = filtered.slice(0, visibleCount);
  const remaining = filtered.length - visibleItems.length;
  const hasToggle = filtered.length > PAGE_SIZE;

  return (
    <Card className="enter-soft divide-y overflow-clip">
      {visibleItems.map((item) => (
        <PullRow key={item.id} item={item} showSource={showSource} onOpen={onOpen} />
      ))}
      {hasToggle && (
        <button
          type="button"
          onClick={() => setVisibleCount(remaining > 0 ? Math.min(filtered.length, visibleCount + PAGE_SIZE) : PAGE_SIZE)}
          className="flex w-full items-center justify-center gap-1.5 py-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
        >
          {remaining > 0 ? (
            <>
              <ChevronDown size={13} />
              {copy.home.showMorePulls(Math.min(PAGE_SIZE, remaining))}
            </>
          ) : (
            <>
              <ChevronUp size={13} />
              {copy.home.showLessPulls}
            </>
          )}
        </button>
      )}
    </Card>
  );
}
