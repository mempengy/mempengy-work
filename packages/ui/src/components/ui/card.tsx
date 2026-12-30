import { Slot } from '@radix-ui/react-slot';
import type { ReactNode, ComponentType } from 'react';
import { cn } from '@/lib/utils';

export const cardClass = (interactive?: boolean) =>
  cn('rounded-lg border bg-card shadow-card', interactive && 'cursor-pointer transition-colors hover:border-primary/45 hover:bg-accent/40');

/** A bordered surface. Use `asChild` to make a button or link look like a card; `interactive` adds hover feedback. */
export function Card({
  className: cls,
  asChild,
  interactive,
  children,
  ...props
}: {
  className?: string;
  asChild?: boolean;
  interactive?: boolean;
  children?: ReactNode;
  [k: string]: unknown;
}) {
  const Comp = (asChild ? Slot : 'div') as ComponentType<Record<string, unknown>>;

  return (
    <Comp {...props} className={cn(cardClass(interactive), cls)}>
      {children}
    </Comp>
  );
}
