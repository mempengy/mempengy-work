import { ChevronDown, ListChecks, Loader2, Circle, CircleDot } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import type { Block } from '../../../../shared/transcript';
import { cn } from '@/lib/utils';
import { AnimatedCheck, Collapse } from '../ui/motion';
import { useCanAnimate, useEnter } from './enter';
import { Badge } from '../ui/badge';
import { copy } from '../../../../themes/active';

/** `live`: the agent is still working on this plan. Otherwise nothing animates, and if the run was stopped the plan says so. */
export function PlanCard({ b, live, stopped }: { b: Extract<Block, { kind: 'plan' }>; live: boolean; stopped: boolean }) {
  const done = b.todos.filter((t) => t.status === 'completed').length;
  const allDone = b.todos.length > 0 && done === b.todos.length;
  const halted = !live && done < b.todos.length;
  const [open, setOpen] = useState(!allDone || live);
  useEffect(() => {
    if (allDone && !live) {
      setOpen(false);
    } else if (live) {
      setOpen(true);
    }
  }, [allDone, live]);
  const canAnimate = useCanAnimate(b.id);

  return (
    <div class={cn(useEnter(b.id), 'rounded-lg border bg-card p-3.5 shadow-card')}>
      <button type="button" onClick={() => setOpen((o) => !o)} class="flex w-full items-center gap-2 text-left">
        <ListChecks size={14} class={cn('shrink-0', allDone ? 'text-success' : 'text-primary')} />
        <span class="font-medium">{copy.chat.plan.title}</span>
        <span class="text-xs tabular-nums text-muted-foreground">{copy.chat.plan.progress(done, b.todos.length)}</span>
        {stopped && halted && <Badge shape="pill">{copy.chat.plan.stopped}</Badge>}
        <div class="relative ml-auto h-1.5 w-28 overflow-hidden rounded-full bg-muted">
          <div
            class={cn(
              'relative h-full overflow-hidden rounded-full transition-[width,background-color] duration-700 ease-[var(--ease)]',
              halted ? 'bg-muted-foreground/40' : allDone ? 'bg-success' : 'bg-primary'
            )}
            style={{ width: `${Math.max(4, (done / Math.max(1, b.todos.length)) * 100)}%` }}
          >
            {live && done < b.todos.length && (
              <div
                class="absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-highlight/40 to-transparent"
                style={{ animation: 'sweep 1.6s linear infinite' }}
              />
            )}
          </div>
        </div>
        <ChevronDown size={13} class={cn('shrink-0 text-muted-foreground transition-transform duration-200 ease-[var(--ease)]', !open && '-rotate-90')} />
      </button>
      <Collapse open={open}>
        <ul class="space-y-1.5 pt-2.5">
          {b.todos.map((t, i) => (
            <li key={i} class="flex items-center gap-2">
              <span class="grid size-[14px] place-items-center">
                {t.status === 'completed' ? (
                  <AnimatedCheck animate={live && canAnimate} class="text-success" />
                ) : t.status === 'in_progress' ? (
                  live ? (
                    <Loader2 size={14} class="animate-spin text-primary" />
                  ) : (
                    <CircleDot size={14} class="text-muted-foreground" />
                  )
                ) : (
                  <Circle size={14} class="text-muted-foreground/50" />
                )}
              </span>
              <span
                class={cn(
                  'strike transition-colors',
                  t.status === 'in_progress' && live
                    ? 'font-medium text-foreground'
                    : t.status === 'completed'
                      ? 'text-muted-foreground/65'
                      : 'text-muted-foreground'
                )}
                data-done={t.status === 'completed'}
              >
                {t.content}
              </span>
            </li>
          ))}
        </ul>
      </Collapse>
    </div>
  );
}
