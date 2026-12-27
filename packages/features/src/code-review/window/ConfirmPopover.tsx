import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { Button } from '@mempengy/ui/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@mempengy/ui/components/ui/popover';
import { copy } from '@mempengy/shared/features/code-review/copy';

/** Compact confirmation popover for destructive actions (dismiss finding, delete comment, sign out, etc.). */
export function ConfirmPopover({
  title,
  confirmLabel,
  disabled = false,
  align = 'end',
  onConfirm,
  children
}: {
  title: string;
  confirmLabel: string;
  disabled?: boolean;
  align?: 'start' | 'center' | 'end';
  onConfirm: () => void;
  children: ComponentChildren;
}) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align={align} class="w-auto min-w-48 p-2.5">
        <div class="text-xs font-medium text-foreground">{title}</div>
        <div class="mt-2.5 flex items-center justify-end gap-1.5">
          <Button variant="ghost" size="sm" onClick={() => setIsOpen(false)}>
            {copy.thread.cancel}
          </Button>
          <Button
            variant="danger"
            size="sm"
            disabled={disabled}
            onClick={() => {
              setIsOpen(false);
              onConfirm();
            }}
          >
            {confirmLabel}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
