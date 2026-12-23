import { signal } from '@preact/signals';
import { ChevronDown, Loader2, Sparkles, TriangleAlert, Wrench } from 'lucide-preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { STANDALONE_TOOLS } from '../../../../shared/transcript';
import { activityPeekItem, isItemLive, summarize, type GroupItem } from '@/groups';
import { activeId } from '@/state';
import { computerSession } from '@/state/computer';
import { workingTabs } from '@/browser';
import type { ToolDraft } from '@/tool-drafts';
import { cn } from '@/lib/utils';
import { Collapse } from '../ui/motion';
import { ThoughtBlock } from './ThoughtBlock';
import { draftLabel, draftsOf } from './draft-words';
import { ElapsedTime } from './ElapsedTime';
import { GroupLine } from './GroupLine';
import { StepSpinner } from './StepSpinner';
import { useEnter } from './enter';
import { copy } from '../../../../themes/active';
import { toolIcon, toolMeta } from './tool-words';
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

/** What the group is doing now. The words before it stay the same while work goes on, so that only this changes. */
function useGroupPeek(group: ReturnType<typeof readGroup>, isWorking: boolean, draft: ToolDraft | undefined): string | undefined {
  const { peekItem } = group;
  const step = isWorking && peekItem ? peekLabel(peekItem) : undefined;

  return useSettledText(draft ? draftLabel(draft) : step);
}

/** A call the model is writing or has written, where its own row will be once it starts. */
function DraftRow({ draft }: { draft: ToolDraft }) {
  return (
    <div class="activity-row flex w-full items-center gap-2 px-1 py-1 text-muted-foreground">
      <span class="activity-icon shrink-0 opacity-70">{toolIcon(draft.name)}</span>
      <span class="min-w-0 flex-1 truncate">{draftLabel(draft)}</span>
      <StepSpinner />
      {/* As wide as the arrow the row gets once it starts, so the spinner does not move. */}
      <span class="w-3 shrink-0" />
    </div>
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

/** Tells which steps take the place of a call's row that was already on screen, by their place in the list. */
function useTakenOver(itemCount: number, draftCount: number) {
  const before = useRef({ itemCount, draftCount });
  useLayoutEffect(() => {
    before.current = { itemCount, draftCount };
  }, [itemCount, draftCount]);

  return (i: number) => i >= before.current.itemCount && i < before.current.itemCount + before.current.draftCount;
}

interface GroupStepsProps {
  items: GroupItem[];
  drafts: ToolDraft[];
  threadId?: string;
  isOpen: boolean;
  isWorking: boolean;
}

/** The steps of an open group, and after them the calls that are written but have not started. */
function GroupSteps({ items, drafts, threadId, isOpen, isWorking }: GroupStepsProps) {
  // A standalone call gets its row outside the group.
  const draftRows = drafts.filter((draft) => !STANDALONE_TOOLS.has(draft.name));
  const isTakingOver = useTakenOver(items.length, draftRows.length);
  const { listRef, fade, updateFade } = useListFade(isOpen, items.length + draftRows.length, isWorking);

  return (
    <div class="relative ml-[11px] mt-0.5 border-l">
      <div ref={listRef} onScroll={updateFade} class="activity-nested scroll-y flex max-h-96 flex-col pl-2">
        {items.map((item, i) =>
          item.kind === 'thought' ? (
            <ThoughtBlock key={item.id} b={item} />
          ) : (
            <ToolCard key={item.id} b={item} threadId={threadId} isTakingOver={isTakingOver(i)} />
          )
        )}
        {draftRows.map((draft) => (
          <DraftRow key={draft.index} draft={draft} />
        ))}
      </div>
      {fade.top && <div class="pointer-events-none absolute inset-x-0 top-0 h-6 bg-gradient-to-b from-background to-transparent" />}
      {fade.bottom && <div class="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-background to-transparent" />}
    </div>
  );
}

interface ActivityGroupProps {
  items: GroupItem[];
  active?: boolean;
  threadId?: string;
  /** When the run started, so the clock goes on from the line shown before the first step. Without it, the group's own start. */
  runStartedAt?: number;
}

/** Uninterrupted thoughts and tool calls folded into one expandable line. Collapsed by default; user can toggle. */
export function ActivityGroup({ items, active = false, threadId, runStartedAt }: ActivityGroupProps) {
  const group = useMemo(() => readGroup(items), [items]);
  const isWorking = !!group.current || active;
  const latest = findPeekedShot(items, isWorking, threadId);
  const [open, toggleOpen] = useGroupOpen(items[0]);
  const drafts = draftsOf(active ? threadId : undefined);
  const peek = useGroupPeek(group, isWorking, drafts.at(-1));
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
        <GroupLine label={isWorking ? copy.chat.status.working : undefined} peek={peek} summary={group.summary} summaryEnter={summaryEnter} />
        {isWorking && <ElapsedTime startedAt={runStartedAt ?? items[0].startedAt} />}
        {!isWorking && group.failed && <TriangleAlert size={13} class="text-danger" />}
        <ChevronDown size={12} class={cn('shrink-0 transition-transform duration-300 ease-[var(--ease)]', !open && '-rotate-90')} />
      </button>
      {!open && latest?.kind === 'tool' && latest.image && <Screenshot src={latest.image} label={toolMeta(latest.name, latest.args).label} />}
      <Collapse open={open}>
        <GroupSteps items={items} drafts={drafts} threadId={threadId} isOpen={open} isWorking={isWorking} />
      </Collapse>
    </div>
  );
}
