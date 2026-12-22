import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentChildren, ComponentType as ElementType, JSX } from 'preact';
import { cn } from '@/lib/utils';

const buttonVariants = cva(
  'press inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-[13px] font-medium focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 no-drag',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:opacity-90 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100',
        outline: 'border bg-card hover:bg-accent',
        ghost: 'hover:bg-accent text-muted-foreground hover:text-foreground',
        danger: 'border text-danger hover:bg-danger/10'
      },
      size: {
        default: 'h-8 px-3',
        sm: 'h-7 px-2.5 text-xs',
        icon: 'h-7 w-7',
        'icon-xs': 'size-5 rounded-md',
        xs: 'h-auto gap-1 px-1.5 py-0.5 text-[11px] font-normal'
      }
    },
    defaultVariants: { variant: 'default', size: 'default' }
  }
);

type Props = JSX.IntrinsicElements['button'] & VariantProps<typeof buttonVariants> & { asChild?: boolean; children?: ComponentChildren };

export function Button({ className, class: cls, variant, size, asChild, ...props }: Props) {
  const Comp = (asChild ? Slot : 'button') as ElementType<Record<string, unknown>>;

  return <Comp {...props} class={cn(buttonVariants({ variant, size }), cls as string, className as string)} />;
}
