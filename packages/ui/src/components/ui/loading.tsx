import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

/** Subtle centered spinner for full-page, dialog, or pane loading states. */
export function LoadingSpinner({ label, className }: { label?: string; className?: string }) {
  return (
    <div role="status" className={cn('enter-soft flex items-center justify-center gap-2 text-xs text-muted-foreground', className)}>
      <Loader2 size={14} className="shrink-0 animate-spin text-muted-foreground/80" />
      {label && <span>{label}</span>}
    </div>
  );
}

/** Layout-matched skeleton cards for Settings, Plugins, Connectors, and Skills panels. */
export function PanelSkeleton({
  cards = 4,
  columns = 2,
  hasToolbar = false,
  className
}: {
  cards?: number;
  columns?: 1 | 2;
  hasToolbar?: boolean;
  className?: string;
}) {
  return (
    <div role="status" aria-busy="true" className={cn('enter-soft grid gap-3.5', className)}>
      {hasToolbar && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="h-8 w-56 animate-pulse rounded-md bg-muted/70" />
          <div className="h-8 w-24 animate-pulse rounded-md bg-muted/55" />
          <div className="h-8 w-28 animate-pulse rounded-md bg-muted/45" />
        </div>
      )}
      <div className={cn('grid grid-cols-1 gap-2.5', columns === 2 && 'md:grid-cols-2')}>
        {Array.from({ length: cards }, (_, i) => (
          <div key={i} className="flex items-start gap-3 rounded-lg border bg-card/60 px-3.5 py-3">
            <div className="mt-0.5 size-8 shrink-0 animate-pulse rounded-md bg-muted/75" />
            <div className="min-w-0 flex-1 space-y-2 pt-0.5">
              <div className="h-3.5 w-2/5 animate-pulse rounded bg-muted/80" />
              <div className="h-3 w-4/5 animate-pulse rounded bg-muted/55" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
