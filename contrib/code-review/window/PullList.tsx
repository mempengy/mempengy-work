import { Loader2 } from 'lucide-preact';
import type { InboxItem } from './openReview';
import { PullRow } from './PullRow';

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
      <div class="grid place-items-center rounded-xl border bg-card py-10 text-muted-foreground">
        <Loader2 size={16} class="animate-spin" />
      </div>
    );
  }

  if (items.length === 0) {
    return <div class="rounded-xl border border-dashed bg-card py-10 text-center text-xs text-muted-foreground">{emptyText}</div>;
  }

  return (
    <div class="divide-y overflow-clip rounded-xl border bg-card shadow-card">
      {items.map((item) => (
        <PullRow key={item.id} item={item} showSource={showSource} onOpen={onOpen} />
      ))}
    </div>
  );
}
