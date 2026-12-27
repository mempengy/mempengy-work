import { Loader2 } from 'lucide-preact';
import type { ComponentChildren } from 'preact';

export function ThinkingRow({ label, icon }: { label: string; /** Replaces the spinner. */ icon?: ComponentChildren }) {
  return (
    <div class="activity-row enter flex items-center gap-2 px-1 py-1 text-muted-foreground">
      <span class="activity-icon shrink-0 opacity-70">{icon ?? <Loader2 size={14} class="animate-spin text-primary" />}</span>
      <span key={label} class="ticker-in shimmer font-medium">
        {label}
      </span>
    </div>
  );
}
