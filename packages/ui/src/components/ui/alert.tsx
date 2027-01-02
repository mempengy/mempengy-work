import { AlertCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** An inline error message. Announced to screen readers. */
export function Alert({ children, className: cls, icon = true }: { children: ReactNode; className?: string; icon?: boolean }) {
  return (
    <div role="alert" className={cn('flex items-start gap-1.5 rounded-md bg-danger/10 px-2.5 py-2 text-xs text-danger', cls)}>
      {icon && <AlertCircle size={13} className="mt-px shrink-0" />}
      <span className="min-w-0 flex-1 select-text break-words">{children}</span>
    </div>
  );
}
