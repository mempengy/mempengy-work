import { signal } from '@preact/signals';
import { ChevronDown, Loader2, Sparkles, TriangleAlert, Wrench } from 'lucide-preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { activityPeekItem, isItemLive, summarize, type GroupItem } from '@/groups';
import { activeId } from '@/state';
import { computerSession } from '@/state/computer';
import { workingTabs } from '@/browser';
import { draftLabel } from '@/tool-drafts';
import { cn } from '@/lib/utils';
import { Collapse } from '../ui/motion';
import { ThoughtBlock } from './ThoughtBlock';
import { useElapsed } from './use-elapsed';
import { useEnter } from './enter';
import { copy } from '../../../../themes/active';
import { toolMeta } from './tool-words';
import { Screenshot, ToolCard } from './tool-display';

/** The fold of consecutive thoughts and tool calls. */

/** Holds a value steady for at least `minIntervalMs` so fade-in transitions finish before the next text swap. */
export function useSettledText(value: string | undefined, minIntervalMs = 280): string | undefined {
  const [shown, setShown] = useState(value);
  const lastAt = useRef(0);
  useEffect(() => {
    if (value === undefined) {
      setShown(undefined);
      lastAt.current = 0;

      return;
    }

    if (value === shown) {
      return;
    }

    const elapsed = Date.now() - lastAt.current;
    if (elapsed >= minIntervalMs) {
      lastAt.current = Date.now();
      setShown(value);

      return;
    }

    const timer = setTimeout(() => {
      lastAt.current = Date.now();
      setShown(value);
    }, minIntervalMs - elapsed);

    return () => clearTimeout(timer);
  }, [value, shown, minIntervalMs]);

  return shown;
}

/** The group's one-line peek at an item: a thought, or the label of a tool call. */
export function peekLabel(item: GroupItem): string {
  if (item.kind === 'thought') {
    return copy.chat.status.thinking;
  }

  return toolMeta(item.name, item.args, item.state === 'running' || item.state === 'waiting').label;
}

export function groupIcon(isWorking: boolean, hasTools: boolean) {
  if (isWorking) {
    return <Loader2 size={14} class="animate-spin text-primary" />;
  }

  return hasTools ? <Wrench size={14} /> : <Sparkles size={14} />;
}

/** What a group of thoughts and calls adds up to. */
export function readGroup(items: GroupItem[]) {
  const tools = items.filter((item) => item.kind === 'tool');

  return {
    current: [...items].reverse().find(isItemLive),
    peekItem: activityPeekItem(items),
    hasTools: tools.length > 0,
    failed: tools.some((tool) => tool.state === 'error'),
    summary: summarize(items)
  };
}

/** The scrolling list of an open group: follows the latest item while work goes on, and fades the edges that have more. */
export function useListFade(open: boolean, itemCount: number, stayOpen: boolean) {
  const listRef = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState({ top: false, bottom: false });
  const updateFade = () => {
    const el = listRef.current;
    if (!el) {
      return;
    }

    setFade({ top: el.scrollTop > 2, bottom: el.scrollHeight - el.scrollTop - el.clientHeight > 2 });
  };

  useEffect(() => {
    if (!open) {
      return;
    }

    const el = listRef.current;
    if (!el) {
      return;
    }

    if (stayOpen) {
      el.scrollTop = el.scrollHeight;
    }

    updateFade();
    const ro = new ResizeObserver(updateFade);
    ro.observe(el);

    return () => ro.disconnect();
  }, [open, itemCount, stayOpen]);

  return { listRef, fade, updateFade };
}

/** Slides the peek along when the label before it changes width, so it does not jump. */
export function useSlidingPeek(before: string | undefined, peek: string | undefined) {
  const peekRef = useRef<HTMLSpanElement>(null);
  const previousLeft = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = peekRef.current;
    if (!el) {
      previousLeft.current = null;

      return;
    }

    const nextLeft = el.getBoundingClientRect().left;
    const previous = previousLeft.current;
    previousLeft.current = nextLeft;
    if (previous === null) {
      return;
    }

    const dx = previous - nextLeft;
    if (Math.abs(dx) < 1) {
      return;
    }

    el.style.transition = 'none';
    el.style.transform = `translateX(${dx}px)`;
    void el.offsetWidth;
    el.style.transition = 'transform 240ms var(--ease)';
    el.style.transform = '';
  }, [before, peek]);

  return peekRef;
}

export interface GroupLabels {
  group: ReturnType<typeof readGroup>;
  isWorking: boolean;
  isActive: boolean;
  threadId: string | undefined;
}

function workingLabel(isWorking: boolean, isThinking: boolean): string | undefined {
  if (!isWorking) {
    return undefined;
  }

  return isThinking ? copy.chat.status.thinking : copy.chat.status.working;
}

/** The words of the group's line while work goes on. */
export function useGroupLabels({ group, isWorking, isActive, threadId }: GroupLabels) {
  const { current, peekItem } = group;
  const thoughtSecs = useElapsed(current?.kind === 'thought' ? current.startedAt : undefined, current?.kind === 'thought' && current.streaming);
  const liveThought = current?.kind === 'thought' ? current : undefined;
  // A long tool call has no block until it is whole. While the model streams it, the draft is what the group is doing, so it takes the peek instead of the last finished action.
  const draft = isActive && threadId ? draftLabel(threadId) : null;
  const rawActionPeek = draft ?? (isWorking && peekItem ? peekLabel(peekItem) : undefined);

  return {
    label: useSettledText(workingLabel(isWorking, !!liveThought)),
    peek: useSettledText(rawActionPeek),
    elapsed: liveThought && thoughtSecs >= 1 ? copy.common.seconds(thoughtSecs) : undefined
  };
}

export function GroupLine({ label, peek, summary, summaryEnter }: { label?: string; peek?: string; summary: string; summaryEnter: string }) {
  const peekRef = useSlidingPeek(label, peek);

  return (
    <span class="flex min-w-0 flex-1 items-baseline gap-2.5 overflow-hidden">
      {label ? (
        <>
          <span key={label} class="ticker-in shimmer shrink-0 truncate font-medium">
            {label}
          </span>
          {peek && (
            <span ref={peekRef} class="min-w-0 flex-1 overflow-hidden">
              <span key={peek} class="ticker-in block truncate text-muted-foreground/70">
                {peek}
              </span>
            </span>
          )}
        </>
      ) : (
        <span key={summary} class={cn(summaryEnter, 'truncate')}>
          {summary}
        </span>
      )}
    </span>
  );
}

/**
 * While a tool that takes screenshots is at work, the newest one stays in view even with the list closed. Where a live card shows
 * the window or tab itself, it needs no copy here.
 */
function findPeekedShot(items: GroupItem[], isWorking: boolean, threadId: string | undefined) {
  const shot = isWorking ? [...items].reverse().find((item) => item.kind === 'tool' && !!item.image) : undefined;
  const chat = threadId ?? activeId.value;
  if (shot?.kind !== 'tool' || !chat) {
    return shot;
  }

  const hasLiveCard = shot.name.startsWith('computer_')
    ? computerSession.value?.threadId === chat && !!computerSession.value.window
    : !!workingTabs.value[chat];

  return hasLiveCard ? undefined : shot;
}

/** The groups the user opened. Kept outside the component: a group under way is drawn elsewhere once it is done. */
const openGroups = signal<ReadonlySet<string>>(new Set());

function useGroupOpen(first: GroupItem) {
  const key = first.kind === 'tool' ? first.callId : `thought:${first.startedAt}`;
  const toggle = () => {
    const next = new Set(openGroups.value);
    if (!next.delete(key)) {
      next.add(key);
    }

    openGroups.value = next;
  };

  return [openGroups.value.has(key), toggle] as const;
}

/** Uninterrupted thoughts and tool calls folded into one expandable line. Collapsed by default; user can toggle. */
export function ActivityGroup({ items, active = false, threadId }: { items: GroupItem[]; active?: boolean; threadId?: string }) {
  const group = useMemo(() => readGroup(items), [items]);
  const isWorking = !!group.current || active;
  const latest = findPeekedShot(items, isWorking, threadId);
  const [open, toggleOpen] = useGroupOpen(items[0]);
  const { listRef, fade, updateFade } = useListFade(open, items.length, isWorking);
  const { label, peek, elapsed } = useGroupLabels({ group, isWorking, isActive: active, threadId });
  const groupEnter = useEnter(items[0].id);
  const summaryEnter = useEnter(items[0].id, 'ticker-in');

  return (
    <div class={groupEnter}>
      <button
        type="button"
        aria-expanded={open}
        class="activity-row group flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-muted-foreground transition-colors hover:text-foreground"
        onClick={toggleOpen}
      >
        <span class="activity-icon shrink-0 opacity-70">{groupIcon(isWorking, group.hasTools)}</span>
        <GroupLine label={label} peek={peek} summary={group.summary} summaryEnter={summaryEnter} />
        {elapsed && <span class="shrink-0 text-xs tabular-nums text-muted-foreground/70">{elapsed}</span>}
        {!isWorking && group.failed && <TriangleAlert size={13} class="text-danger" />}
        <ChevronDown size={12} class={cn('shrink-0 transition-transform duration-300 ease-[var(--ease)]', !open && '-rotate-90')} />
      </button>
      {!open && latest?.kind === 'tool' && latest.image && <Screenshot src={latest.image} label={toolMeta(latest.name, latest.args).label} />}
      <Collapse open={open}>
        <div class="relative ml-[11px] mt-0.5 border-l">
          <div ref={listRef} onScroll={updateFade} class="activity-nested scroll-y flex max-h-96 flex-col pl-2">
            {items.map((item) => (item.kind === 'thought' ? <ThoughtBlock key={item.id} b={item} /> : <ToolCard key={item.id} b={item} threadId={threadId} />))}
          </div>
          {fade.top && <div class="pointer-events-none absolute inset-x-0 top-0 h-6 bg-gradient-to-b from-background to-transparent" />}
          {fade.bottom && <div class="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-background to-transparent" />}
        </div>
      </Collapse>
    </div>
  );
}
