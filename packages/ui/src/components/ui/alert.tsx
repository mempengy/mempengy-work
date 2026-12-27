import { AlertCircle } from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import { cn } from '@/lib/utils';

/** An inline error message. Announced to screen readers. */
export function Alert({ children, class: cls, icon = true }: { children: ComponentChildren; class?: string; icon?: boolean }) {
  return (
    <div role="alert" class={cn('flex items-start gap-1.5 rounded-md bg-danger/10 px-2.5 py-2 text-xs text-danger', cls)}>
      {icon && <AlertCircle size={13} class="mt-px shrink-0" />}
      <span class="min-w-0 flex-1 select-text break-words">{children}</span>
    </div>
  );
}
