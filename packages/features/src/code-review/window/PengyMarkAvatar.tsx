import { cn, Mark } from '@mempengy/feature-api/renderer';

/** Pengy's line-art penguin inside a soft warm badge disc, used for findings, summaries, and thread replies. */
export function PengyMarkAvatar({ size = 'md', hop = false, className: cls }: { size?: 'sm' | 'md'; hop?: boolean; className?: string }) {
  const isSmall = size === 'sm';

  return (
    <span
      className={cn(
        'group/mark grid shrink-0 place-items-center rounded-full border border-primary/25 bg-primary/10 text-foreground',
        isSmall ? 'size-5' : 'size-6',
        cls
      )}
      aria-hidden="true"
    >
      <Mark size={isSmall ? 14 : 16} hop={hop} blink={false} />
    </span>
  );
}
