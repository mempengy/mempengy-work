import { Slot } from '@radix-ui/react-slot';
import type { ComponentChildren, ComponentType } from 'preact';
import { cn } from '@/lib/utils';

export const cardClass = (interactive?: boolean) =>
  cn('rounded-lg border bg-card shadow-card', interactive && 'cursor-pointer transition-colors hover:border-primary/45 hover:bg-accent/40');

/** A bordered surface. Use `asChild` to make a button or link look like a card; `interactive` adds hover feedback. */
export function Card({
  class: cls,
  asChild,
  interactive,
  children,
  ...props
}: {
  class?: string;
  asChild?: boolean;
  interactive?: boolean;
  children?: ComponentChildren;
  [k: string]: unknown;
}) {
  const Comp = (asChild ? Slot : 'div') as ComponentType<Record<string, unknown>>;

  return (
    <Comp {...props} class={cn(cardClass(interactive), cls)}>
      {children}
    </Comp>
  );
}
