import { cva, type VariantProps } from 'class-variance-authority';
import type { JSX } from 'preact';
import { cn } from '@/lib/utils';

const badgeVariants = cva('inline-flex shrink-0 items-center text-[11px]', {
  variants: {
    variant: {
      muted: 'bg-muted text-muted-foreground',
      primary: 'bg-primary/10 font-medium text-primary',
      success: 'bg-success/15 font-medium text-success',
      warning: 'bg-warning/15 font-medium text-warning',
      danger: 'bg-danger/10 font-medium text-danger',
      solid: 'bg-primary text-primary-foreground'
    },
    shape: { square: 'rounded-sm px-1.5 py-0.5', pill: 'rounded-full px-2 py-0.5 font-medium', count: 'rounded-full px-1.5' }
  },
  defaultVariants: { variant: 'muted', shape: 'square' }
});

export function Badge({ variant, shape, class: cls, className, ...props }: JSX.IntrinsicElements['span'] & VariantProps<typeof badgeVariants>) {
  return <span {...props} class={cn(badgeVariants({ variant, shape }), cls as string, className as string)} />;
}
