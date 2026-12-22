import type { ComponentChildren, JSX } from 'preact';
import { cn } from '@/lib/utils';

/** shadcn's input group: one rounded shell around an input and its add-ons. Borderless by default here; the shell, not the input, shows focus. */
export function InputGroup({ class: cls, children, ...props }: JSX.IntrinsicElements['div'] & { children?: ComponentChildren }) {
  return (
    <div
      role="group"
      data-slot="input-group"
      {...props}
      class={cn('flex h-9 min-w-0 items-center rounded-md bg-transparent transition-shadow has-[input:focus-visible]:bg-accent/40', cls as string)}
    >
      {children}
    </div>
  );
}

export function InputGroupAddon({ class: cls, children, ...props }: JSX.IntrinsicElements['div'] & { children?: ComponentChildren }) {
  return (
    <div data-slot="input-group-addon" {...props} class={cn('flex items-center gap-1 text-muted-foreground', cls as string)}>
      {children}
    </div>
  );
}
