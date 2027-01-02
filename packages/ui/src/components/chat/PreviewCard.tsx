import { ArrowUpRight, Maximize2, Minimize2 } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import { useState } from 'react';
import { cn } from '@/lib/utils';
import { copy } from '@mempengy/themes/active';
import { Button } from '../ui/button';

/** A card in the chat for something the agent works in: a picture of it, its name and what is going on. */

interface IconButtonProps {
  label: string;
  onClick: () => void;
  isPressed?: boolean;
  children: ReactNode;
}

function IconButton({ label, onClick, isPressed, children }: IconButtonProps) {
  return (
    <Button variant="ghost" size="icon" aria-label={label} title={label} aria-pressed={isPressed} onClick={onClick}>
      {children}
    </Button>
  );
}

interface PreviewCardProps {
  /** A video or an image. Left out, the card is one line. */
  picture?: ReactNode;
  icon: ReactNode;
  title: string;
  detail: string;
  /** Goes to the real thing. */
  open?: { label: string; onClick: () => void };
  cardRef?: RefObject<HTMLDivElement | null>;
}

export function PreviewCard({ picture, icon, title, detail, open, cardRef }: PreviewCardProps) {
  const [isLarge, setLarge] = useState(false);
  const sizeLabel = isLarge ? copy.chat.preview.shrink : copy.chat.preview.enlarge;

  return (
    <div ref={cardRef} className={cn('flex gap-3 rounded-xl border bg-card p-2.5', isLarge ? 'flex-col-reverse' : 'items-center')}>
      {picture && (
        <div
          className={cn('relative flex shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-muted', isLarge ? 'h-96 w-full' : 'h-28 w-44')}
        >
          {picture}
        </div>
      )}
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-[15px]">
            {icon}
            <span className="truncate">{title}</span>
          </div>
          <div className="truncate text-[13px] text-muted-foreground">{detail}</div>
        </div>
        {open && (
          <IconButton label={open.label} onClick={open.onClick}>
            <ArrowUpRight size={16} />
          </IconButton>
        )}
        {picture && (
          <IconButton label={sizeLabel} isPressed={isLarge} onClick={() => setLarge((wasLarge) => !wasLarge)}>
            {isLarge ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </IconButton>
        )}
      </div>
    </div>
  );
}
