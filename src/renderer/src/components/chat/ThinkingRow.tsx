import { Loader2 } from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { useElapsed } from './use-elapsed';
import { copy } from '../../../../themes/active';

export function ThinkingRow({
  label,
  startedAt: propStartedAt,
  meta,
  icon
}: {
  label: string;
  /** Replaces the spinner. */ icon?: ComponentChildren;
  startedAt?: number;
  /** Shown after the seconds, such as how much has streamed. */ meta?: string;
}) {
  const [fallbackStart] = useState(() => Date.now());
  const secs = useElapsed(propStartedAt ?? fallbackStart, true);

  return (
    <div class="activity-row enter flex items-center gap-2 px-1 py-1 text-muted-foreground">
      <span class="activity-icon shrink-0 opacity-70">{icon ?? <Loader2 size={14} class="animate-spin text-primary" />}</span>
      <span key={label} class="ticker-in shimmer font-medium">
        {label}
      </span>
      {secs >= 1 && <span class="text-xs tabular-nums text-muted-foreground/70">{copy.common.seconds(secs)}</span>}
      {meta && <span class="text-xs tabular-nums text-muted-foreground/70">· {meta}</span>}
    </div>
  );
}
