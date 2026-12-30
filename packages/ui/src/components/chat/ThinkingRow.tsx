import { Loader2 } from 'lucide-react';
import type { ReactNode } from 'react';

export function ThinkingRow({ label, icon }: { label: string; /** Replaces the spinner. */ icon?: ReactNode }) {
  return (
    <div className="activity-row enter flex items-center gap-2 px-1 py-1 text-muted-foreground">
      <span className="activity-icon shrink-0 opacity-70">{icon ?? <Loader2 size={14} className="animate-spin text-primary" />}</span>
      <span key={label} className="ticker-in shimmer font-medium">
        {label}
      </span>
    </div>
  );
}
