import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentChildren } from 'preact';
import { cn } from '@/lib/utils';

const avatarVariants = cva('inline-grid shrink-0 place-items-center rounded-full font-semibold', {
  variants: {
    size: { sm: 'size-5 text-[10px]', md: 'size-6 text-[11px]' },
    tone: { neutral: 'bg-secondary text-secondary-foreground', brand: 'bg-primary text-primary-foreground' }
  },
  defaultVariants: { size: 'md', tone: 'neutral' }
});

/** A round mark for a person: their first letter, or an icon passed as children. */
export function Avatar({
  name,
  children,
  size,
  tone,
  class: cls
}: { name?: string; children?: ComponentChildren; class?: string } & VariantProps<typeof avatarVariants>) {
  return <span class={cn(avatarVariants({ size, tone }), cls)}>{children ?? name?.[0]?.toUpperCase() ?? '?'}</span>;
}
