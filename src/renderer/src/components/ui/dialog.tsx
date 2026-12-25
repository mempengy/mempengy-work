import * as RadixDialog from '@radix-ui/react-dialog';
import { ChevronLeft, X } from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import { overlays } from '@/layout';
import { cn } from '@/lib/utils';
import { Button } from './button';
import { UNMOUNT_ON_CLOSE } from './motion';
import { copy } from '../../../../themes/active';

/** Overlay plus centred content panel. Use inside a Radix Dialog root; Modal wraps it with a header. */
export function DialogFrame({
  class: cls,
  children,
  onPointerDownOutside,
  ...props
}: {
  class?: string;
  children: ComponentChildren;
  'aria-describedby'?: string;
  onInteractOutside?: (e: Event) => void;
  onPointerDownOutside?: (e: Event) => void;
}) {
  return (
    <RadixDialog.Portal forceMount>
      <RadixDialog.Overlay
        forceMount={UNMOUNT_ON_CLOSE}
        class="fixed inset-0 z-40 bg-scrim/40 backdrop-blur-[2px] data-[state=open]:animate-[fade-in_0.18s_var(--ease)] data-[state=closed]:animate-[fade-out_0.14s_ease-in]"
      />
      <RadixDialog.Content
        forceMount={UNMOUNT_ON_CLOSE}
        {...props}
        onPointerDownOutside={(e) => {
          // Under Preact, events in portaled popovers/menus don't bubble through the virtual tree to Dialog's DismissableLayer.
          const target = e.detail?.originalEvent?.target;
          const parent = target instanceof Node ? target.parentElement : null;
          const el = target instanceof Element ? target : parent;
          if (el?.closest('[data-radix-popper-content-wrapper]')) {
            e.preventDefault();
          }

          onPointerDownOutside?.(e);
        }}
        class={cn(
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
  class: cls,
  children
}: {
  open: boolean;
  onOpenChange: (isOpen: boolean) => void;
  title: string;
  description?: string;
  /** Shows a back arrow before the title. */
  onBack?: () => void;
  /** A bar under the content, across the full width, for the buttons that finish the dialog. */
  footer?: ComponentChildren;
  /** Sizes the panel. */
  class?: string;
  children: ComponentChildren;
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
      <DialogFrame class={cls}>
        <div class="flex items-start gap-3 border-b px-5 py-4">
          {onBack && (
            <Button variant="ghost" size="icon" aria-label={copy.common.back} onClick={onBack}>
              <ChevronLeft size={15} />
            </Button>
          )}
          <div class="flex-1">
            <RadixDialog.Title class="text-[15px] font-semibold">{title}</RadixDialog.Title>
            {description && <RadixDialog.Description class="mt-0.5 text-[13px] text-muted-foreground">{description}</RadixDialog.Description>}
          </div>
          <RadixDialog.Close asChild>
            <Button variant="ghost" size="icon" aria-label={copy.common.close}>
              <X size={15} />
            </Button>
          </RadixDialog.Close>
        </div>
        <div class="scroll-y flex-1 select-text px-5 py-4">{children}</div>
        {footer && <div class="flex shrink-0 items-center gap-2 border-t bg-muted/40 px-5 py-3">{footer}</div>}
      </DialogFrame>
    </RadixDialog.Root>
  );
}
