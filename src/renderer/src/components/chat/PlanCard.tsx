import { ChevronDown, ListChecks, Loader2, Circle, CircleDot } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import type { Block } from '../../../../shared/transcript';
import { cn } from '@/lib/utils';
import { AnimatedCheck, Collapse } from '../ui/motion';
import { useCanAnimate, useEnter } from './enter';
import { Badge } from '../ui/badge';
import { copy } from '../../../../themes/active';

function barClass(isHalted: boolean, isAllDone: boolean): string {
  if (isHalted) {
    return 'bg-muted-foreground/40';
  }

  return isAllDone ? 'bg-success' : 'bg-primary';
}

function todoIcon(status: string, isLive: boolean, shouldAnimate: boolean) {
  if (status === 'completed') {
    return <AnimatedCheck animate={shouldAnimate} class="text-success" />;
  }

  if (status !== 'in_progress') {
    return <Circle size={14} class="text-muted-foreground/50" />;
  }

  return isLive ? <Loader2 size={14} class="animate-spin text-primary" /> : <CircleDot size={14} class="text-muted-foreground" />;
}

function todoTextClass(status: string, isLive: boolean): string {
  if (status === 'in_progress' && isLive) {
    return 'font-medium text-foreground';
  }

  return status === 'completed' ? 'text-muted-foreground/65' : 'text-muted-foreground';
}

interface PlanCardProps {
  b: Extract<Block, { kind: 'plan' }>;
  live: boolean;
  stopped: boolean;
  /** Folded to one line that names the step under way, to leave room for what is below it. */
  isCompact?: boolean;
}

/** Open while the agent works on the plan and closed once it is all done, unless a compact card was asked for. */
function usePlanOpen(isAllDone: boolean, live: boolean, isCompact: boolean) {
  const [open, setOpen] = useState(!isCompact && (!isAllDone || live));
  useEffect(() => {
    if (isCompact || (isAllDone && !live)) {
      setOpen(false);
    } else if (live) {
      setOpen(true);
    }
  }, [isAllDone, live, isCompact]);

  return [open, setOpen] as const;
}

/** `live`: the agent is still working on this plan. Otherwise nothing animates, and if the run was stopped the plan says so. */
export function PlanCard({ b, live, stopped, isCompact = false }: PlanCardProps) {
  const done = b.todos.filter((todo) => todo.status === 'completed').length;
  const allDone = b.todos.length > 0 && done === b.todos.length;
  const halted = !live && done < b.todos.length;
  const [open, setOpen] = usePlanOpen(allDone, live, isCompact);
  const current = isCompact && !open ? b.todos.find((todo) => todo.status === 'in_progress')?.content : undefined;
  const canAnimate = useCanAnimate(b.id);

  return (
    <div class={cn(useEnter(b.id), 'rounded-lg border bg-card p-3.5 shadow-card')}>
      <button type="button" onClick={() => setOpen((isOpen) => !isOpen)} class="flex w-full items-center gap-2 text-left">
        <ListChecks size={14} class={cn('shrink-0', allDone ? 'text-success' : 'text-primary')} />
        <span class="shrink-0 font-medium">{copy.chat.plan.title}</span>
        <span class="shrink-0 text-xs tabular-nums text-muted-foreground">{copy.chat.plan.progress(done, b.todos.length)}</span>
        {current && <span class="min-w-0 truncate text-xs text-muted-foreground">{current}</span>}
        {stopped && halted && <Badge shape="pill">{copy.chat.plan.stopped}</Badge>}
        <div class="relative ml-auto h-1.5 w-28 shrink-0 overflow-hidden rounded-full bg-muted">
          <div
            class={cn(
              'relative h-full overflow-hidden rounded-full transition-[width,background-color] duration-700 ease-[var(--ease)]',
              barClass(halted, allDone)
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
          {b.todos.map((todo, i) => (
            <li key={i} class="flex items-center gap-2">
              <span class="grid size-[14px] place-items-center">{todoIcon(todo.status, live, live && canAnimate)}</span>
              <span class={cn('strike transition-colors', todoTextClass(todo.status, live))} data-done={todo.status === 'completed'}>
                {todo.content}
              </span>
            </li>
          ))}
        </ul>
      </Collapse>
    </div>
  );
}
