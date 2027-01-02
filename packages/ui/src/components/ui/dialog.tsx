import * as RadixDialog from '@radix-ui/react-dialog';
import { ChevronLeft, X } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { useEffect } from 'react';
import { overlays } from '@/layout';
import { cn } from '@/lib/utils';
import { Button } from './button';
import { copy } from '@mempengy/themes/active';

/** Overlay plus centred content panel. Use inside a Radix Dialog root; Modal wraps it with a header. */
export function DialogFrame({
  className: cls,
  children,
  ...props
}: {
  className?: string;
  children: ReactNode;
  'aria-describedby'?: string;
  onInteractOutside?: ComponentProps<typeof RadixDialog.Content>['onInteractOutside'];
  onPointerDownOutside?: ComponentProps<typeof RadixDialog.Content>['onPointerDownOutside'];
}) {
  return (
    <RadixDialog.Portal>
      <RadixDialog.Overlay className="fixed inset-0 z-50 bg-scrim/40 backdrop-blur-[2px] data-[state=open]:animate-[fade-in_0.18s_var(--ease)] data-[state=closed]:animate-[fade-out_0.14s_ease-in]" />
      <RadixDialog.Content
        {...props}
        className={cn(
          'fixed left-1/2 top-1/2 z-50 flex max-h-[86vh] w-[640px] max-w-[92vw] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-popover outline-none data-[state=open]:animate-[dialog-in_0.2s_var(--ease)] data-[state=closed]:animate-[dialog-out_0.14s_ease-in]',
          cls
        )}
      >
        {children}
      </RadixDialog.Content>
    </RadixDialog.Portal>
  );
}

/** Modal. While open it hides the native view, which would otherwise paint over it. */
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  onBack,
  footer,
  className: cls,
  children
}: {
  open: boolean;
  onOpenChange: (isOpen: boolean) => void;
  title: string;
  description?: string;
  /** Shows a back arrow before the title. */
  onBack?: () => void;
  /** A bar under the content, across the full width, for the buttons that finish the dialog. */
  footer?: ReactNode;
  /** Sizes the panel. */
  className?: string;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) {
      return;
    }

    overlays.value++;

    return () => void overlays.value--;
  }, [open]);

  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <DialogFrame className={cls}>
        <div className="flex items-start gap-3 border-b px-5 py-4">
          {onBack && (
            <Button variant="ghost" size="icon" aria-label={copy.common.back} onClick={onBack}>
              <ChevronLeft size={15} />
            </Button>
          )}
          <div className="flex-1">
            <RadixDialog.Title className="text-[15px] font-semibold">{title}</RadixDialog.Title>
            {description && <RadixDialog.Description className="mt-0.5 text-[13px] text-muted-foreground">{description}</RadixDialog.Description>}
          </div>
          <RadixDialog.Close asChild>
            <Button variant="ghost" size="icon" aria-label={copy.common.close}>
              <X size={15} />
            </Button>
          </RadixDialog.Close>
        </div>
        <div className="scroll-y flex-1 select-text px-5 py-4">{children}</div>
        {footer && <div className="flex shrink-0 items-center gap-2 border-t bg-muted/40 px-5 py-3">{footer}</div>}
      </DialogFrame>
    </RadixDialog.Root>
  );
}
