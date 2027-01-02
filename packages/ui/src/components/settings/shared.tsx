import { Trash2 } from 'lucide-react';
import { useEffect, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Card as Surface } from '../ui/card';
import { copy } from '@mempengy/themes/active';

/** Radix closes the whole dialog on Esc; inside an inline editor Esc should only close the editor. */
export const escapeOnly = (fn: () => void) => (e: ReactKeyboardEvent) => {
  if (e.key === 'Escape') {
    e.stopPropagation();
    fn();
  }
};

/** `on` is a healthy item; `isFaulty` marks one that should be working and is not. */
function toneOf(on: boolean, isFaulty: boolean, tones: { faulty: string; on: string; off: string }): string {
  if (isFaulty) {
    return tones.faulty;
  }

  return on ? tones.on : tones.off;
}

export const Dot = ({ on, isFaulty = false }: { on: boolean; isFaulty?: boolean }) => (
  <span
    className={cn(
      'inline-block h-1.5 w-1.5 shrink-0 rounded-full',
      toneOf(on, isFaulty, { faulty: 'bg-danger', on: 'bg-success', off: 'bg-muted-foreground/40' })
    )}
  />
);

/** A card for one item in a list: avatar, title and status on the left, actions on the right, optional expanding body. */
export function Card({
  avatar,
  title,
  status,
  on,
  isFaulty = false,
  actions,
  children
}: {
  avatar: ReactNode;
  title: ReactNode;
  status: ReactNode;
  on: boolean;
  isFaulty?: boolean;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Surface className="min-w-0 overflow-hidden">
      <div className="flex min-w-0 items-center gap-3 px-3.5 py-3">
        <div
          className={cn(
            'flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[12px] font-semibold',
            toneOf(on, isFaulty, { faulty: 'bg-danger/10 text-danger', on: 'bg-success/15 text-success', off: 'bg-muted text-muted-foreground' })
          )}
        >
          {avatar}
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium">{title}</div>
          <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <Dot on={on} isFaulty={isFaulty} />
            <div className="min-w-0 flex-1">{status}</div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">{actions}</div>
      </div>
      {children && <div className="border-t px-3.5 py-3">{children}</div>}
    </Surface>
  );
}

/** Remove with a second click, so one slip never deletes a key or connector. */
export function ConfirmRemove({ label, onConfirm, disabled }: { label: string; onConfirm: () => void; disabled?: boolean }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) {
      return;
    }

    const timer = setTimeout(() => setArmed(false), 3000);

    return () => clearTimeout(timer);
  }, [armed]);

  return armed ? (
    <Button
      size="sm"
      variant="danger"
      onClick={() => {
        setArmed(false);

        return onConfirm();
      }}
      onBlur={() => setArmed(false)}
      autoFocus
    >
      {copy.common.confirm}
    </Button>
  ) : (
    <Button size="icon" variant="ghost" disabled={disabled} onClick={() => setArmed(true)} aria-label={label} title={label}>
      <Trash2 size={14} />
    </Button>
  );
}

export const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export const Field = ({ text, hint, children }: { text: string; hint?: string; children: ReactNode }) => (
  <label className="grid gap-1 text-xs font-medium">
    <span>
      {text} {hint && <span className="font-normal text-muted-foreground">{hint}</span>}
    </span>
    {children}
  </label>
);
