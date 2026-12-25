import { Mark } from '../../../src/feature-api/renderer';
import { Card } from '@/components/ui/card';
import type { InboxItem } from './openReview';
import { PullRow } from './PullRow';

function SkeletonRow() {
  return (
    <div class="flex items-center gap-3 px-4 py-3.5" aria-hidden="true">
      <div class="size-4 shrink-0 animate-pulse rounded-full bg-muted" />
      <div class="min-w-0 flex-1 space-y-2">
        <div class="h-3.5 w-2/3 animate-pulse rounded bg-muted" />
        <div class="h-3 w-2/5 animate-pulse rounded bg-muted/70" />
      </div>
      <div class="h-5 w-10 shrink-0 animate-pulse rounded-full bg-muted/70" />
    </div>
  );
}

export function PullList({
  items,
  isLoading,
  emptyText,
  showSource,
  onOpen
}: {
  items: InboxItem[];
  isLoading: boolean;
  emptyText: string;
  showSource: boolean;
  onOpen: (item: InboxItem) => void;
}) {
  if (isLoading && items.length === 0) {
    return (
      <Card class="divide-y overflow-clip" role="status" aria-busy="true">
        <SkeletonRow />
        <SkeletonRow />
        <SkeletonRow />
      </Card>
    );
  }

  if (items.length === 0) {
    return (
      <Card class="flex flex-col items-center gap-2.5 bg-card/60 px-6 py-9 text-center">
        <Mark size={30} blink={false} />
        <p class="text-[13px] text-muted-foreground">{emptyText}</p>
      </Card>
    );
  }

  return (
    <Card class="enter-soft divide-y overflow-clip">
      {items.map((item) => (
        <PullRow key={item.id} item={item} showSource={showSource} onOpen={onOpen} />
      ))}
    </Card>
  );
}
