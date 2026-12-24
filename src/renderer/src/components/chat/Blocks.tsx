import { useVirtualizer } from '@tanstack/react-virtual';
import type { ComponentChildren, RefObject } from 'preact';
import { memo } from 'preact/compat';
import { useEffect, useMemo, useRef } from 'preact/hooks';
import { isGroupable, isItemLive, type Item } from '@/groups';
import { prepareRows, type PreparedRow, type TurnEnd, type Worked } from './block-rows';
import { isPlanApproval, type Block, type Status, type TState } from '../../../../shared/transcript';
import { assertNever } from '../../../../shared/assert-never';
import { A2UISurfaceView } from '../A2UISurfaceView';
import { ShownBlock } from './ShownBlock';
import { ActivityGroup } from './activity-group';
import { ToolCard } from './tool-display';
import { AskSummary } from './ask';
import { PlanApprovalCard } from './PlanApprovalCard';
import { ApprovalCard } from './ApprovalCard';
import { UserMsg } from './UserMsg';
import { CommentAskRow } from './CommentAskRow';
import { askedComment } from '../../../../shared/comment-asks';
import { TextBlock } from './TextBlock';
import { chatSlots, type RowMarks } from '../../chat-slots';
import { personaName } from '../../state';
import { WakeNote } from './WakeNote';
import { BuildFallback, ModelChange } from './ModelChange';
import { PlanCard } from './PlanCard';
import { ThoughtBlock } from './ThoughtBlock';
import { CompactNote } from './CompactNote';
import { ErrorCard } from './ErrorCard';
import { ChangesCard } from './ChangesCard';
import { LastWindowCard } from './ComputerCard';
import { LastTabCard } from './BrowserCard';
import { CardedShots } from './carded-shots';
import { REVEAL_ROW } from './reveal-row';
import { appName } from './tool-words';
import { computerSession } from '@/state/computer';
import { workingTabs } from '@/browser';
import { createSideChat, forkThread } from '@/agent';
import type { ResponseActions } from './TextBlock';
import { copy } from '../../../../themes/active';

/** The blocks only a feature adds, and draws: see `chatSlots.transcript`. */
type FeatureKind = 'huddle_post' | 'huddle_marker' | 'huddle_roster' | 'huddle_stopped';

/** One non-user block of the transcript. A new block kind that is not handled here fails the build. */
interface BlockContentProps {
  b: Exclude<Block, { kind: 'user' | FeatureKind }>;
  status: Status;
  /** This is the latest plan in the transcript, the only one that can still be live. */
  livePlan: boolean;
  threadId?: string;
  sideChatIndex?: number;
  actions?: ResponseActions;
  isContinued?: boolean;
  replyQuote?: RowMarks['replyQuote'];
}

function BlockContent({ b, status, livePlan, threadId, sideChatIndex, actions, isContinued, replyQuote }: BlockContentProps) {
  switch (b.kind) {
    case 'text':
      return <TextBlock b={b} sideChatIndex={sideChatIndex} actions={actions} isContinued={isContinued} replyQuote={replyQuote} />;
    case 'tool':
      return <ToolCard b={b} threadId={threadId} />;
    case 'plan':
      return <LivePlan block={b} isLatest={livePlan} status={status} />;
    case 'approval':
      return <ApprovalCard b={b} threadId={threadId} />;
    case 'ask':
      return b.status === 'pending' && isPlanApproval(b) ? <PlanApprovalCard b={b} threadId={threadId} /> : <AskSummary b={b} />;
    case 'changes':
      return <ChangesCard b={b} threadId={threadId} />;
    default:
      return <PlainContent b={b} />;
  }
}

/** Only the latest plan can still be running, or have been stopped. */
function LivePlan({ block, isLatest, status }: { block: Extract<Block, { kind: 'plan' }>; isLatest: boolean; status: Status }) {
  const isRunning = status === 'running' || status === 'approval';
  const isStopped = status === 'stopped' || status === 'error';

  return <PlanCard b={block} live={isLatest && isRunning} stopped={isLatest && isStopped} />;
}

/** The blocks that need nothing but themselves. */
function PlainContent({
  b
}: {
  b: Extract<Block, { kind: 'model_change' | 'build_fallback' | 'wake' | 'thought' | 'a2ui' | 'show' | 'compacted' | 'error' }>;
}) {
  switch (b.kind) {
    case 'model_change':
      return <ModelChange b={b} />;
    case 'build_fallback':
      return <BuildFallback b={b} />;
    case 'wake':
      return <WakeNote b={b} />;
    case 'thought':
      return <ThoughtBlock b={b} />;
    case 'a2ui':
      return <A2UISurfaceView code={b.surface} className="overflow-auto rounded-lg border bg-card p-4" />;
    case 'show':
      return <ShownBlock shown={b.shown} />;
    case 'compacted':
      return <CompactNote b={b} />;
    case 'error':
      return <ErrorCard id={b.id} message={b.message} />;
    default:
      return assertNever(b);
  }
}

/** The blocks of a transcript, folded and drawn. The same view serves the conversation and a sub-agent's read-only trace. */
interface BlocksProps {
  st: TState;
  status: Status;
  onRewind?: (userIndex: number) => void;
  onFork?: (userIndex: number, text: string) => void;
  threadId?: string;
  /** The chat whose responses get the hover row (fork, side chat). Defaults to `threadId`. */
  actionsFor?: string;
  /** Scroll container element; enables virtualization once the transcript reaches the threshold. */
  scrollRef?: RefObject<HTMLElement | null>;
  /** An agent's own chat: what a feature told it is what it answers, so it is drawn as messages, not left out. */
  keepsLines?: boolean;
}

const VIRTUALIZE_THRESHOLD = 40;
const ITEM_GAP = 12; // matches gap-3

/** A first guess at each kind's height, before the row is measured. Text and shown content are sized from what they hold. */
const ROW_HEIGHT: Record<Exclude<Block['kind'], 'text' | 'show'>, number> = {
  user: 64,
  tool: 36,
  thought: 36,
  model_change: 36,
  build_fallback: 36,
  wake: 36,
  compacted: 36,
  huddle_marker: 36,
  huddle_stopped: 28,
  huddle_roster: 28,
  huddle_post: 64,
  changes: 120,
  plan: 140,
  approval: 140,
  ask: 140,
  error: 140,
  a2ui: 220
};

const estimateRowHeight = (it: Item): number => {
  if (it.kind === 'group') {
    return 36;
  }

  if (it.b.kind === 'text') {
    return Math.min(480, Math.max(48, Math.ceil(it.b.text.length / 72) * 24));
  }

  return it.b.kind === 'show' ? (it.b.shown.height ?? 360) : ROW_HEIGHT[it.b.kind];
};

/** What drawing a row needs, beside the row. */
interface RowContext {
  status: Status;
  isLast: boolean;
  lastPlanId: number | undefined;
  turnEnds: Map<number, TurnEnd>;
  threadId?: string;
  actionsFor?: string;
  keepsLines: boolean;
  onRewind?: (userIndex: number) => void;
  onFork?: (userIndex: number, text: string) => void;
}

const isBusy = (status: Status) => status === 'running' || status === 'approval';

function UserRow({ block, userIdx, context }: { block: Extract<Block, { kind: 'user' }>; userIdx: number; context: RowContext }) {
  const { onRewind, onFork } = context;
  const commentId = askedComment(block.text);
  if (commentId !== null) {
    return <CommentAskRow messageId={block.id} commentId={commentId} />;
  }

  return (
    <UserMsg
      id={block.id}
      text={block.text}
      attachments={block.attachments}
      at={block.at}
      replyTo={block.replyTo}
      busy={isBusy(context.status)}
      sideChatIndex={userIdx}
      onRewind={onRewind ? () => onRewind(userIdx) : undefined}
      onFork={onFork ? () => onFork(userIdx, block.text) : undefined}
    />
  );
}

/** The hover actions of the response that ends a turn. */
function responseActions(row: PreparedRow, block: Block, context: RowContext): ResponseActions | undefined {
  const { actionsFor } = context;
  const end = block.kind === 'text' ? context.turnEnds.get(block.id) : undefined;
  if (!end || !actionsFor) {
    return undefined;
  }

  const { sideChatIndex } = row;

  return {
    ...end,
    busy: isBusy(context.status),
    onFork: () => void forkThread(actionsFor, sideChatIndex),
    onSideChat: () => void createSideChat(actionsFor, { type: 'chat', label: copy.chat.history.response(row.userIdx + 1), quote: end.text }, sideChatIndex)
  };
}

function Row({ row, context }: { row: PreparedRow; context: RowContext }) {
  const { it, userIdx, sideChatIndex } = row;
  const { status, threadId } = context;
  const isActive = context.isLast && status === 'running';
  if (row.marks.hidden) {
    return null;
  }

  if (it.kind === 'group') {
    return <ActivityGroup items={it.items} active={isActive} threadId={threadId} />;
  }

  const block = it.b;
  const drawn = chatSlots.transcript?.drawRow(block, row.marks, context.keepsLines);
  if (drawn !== undefined) {
    return <>{drawn}</>;
  }

  if (isGroupable(block) && (isActive || isItemLive(block))) {
    return <ActivityGroup items={[block]} active={isActive} threadId={threadId} />;
  }

  if (block.kind === 'user') {
    return <UserRow block={block} userIdx={userIdx} context={context} />;
  }

  // Only the feature that added them draws these.
  if (block.kind === 'huddle_post' || block.kind === 'huddle_marker' || block.kind === 'huddle_roster' || block.kind === 'huddle_stopped') {
    return null;
  }

  return (
    <BlockContent
      b={block}
      status={status}
      livePlan={block.id === context.lastPlanId}
      threadId={threadId}
      sideChatIndex={sideChatIndex}
      actions={responseActions(row, block, context)}
      isContinued={row.marks.isContinued}
      replyQuote={row.marks.replyQuote}
    />
  );
}

/** Whether the live card stands for this, so it needs no card for its last view yet. */
function isLive(target: Worked, threadId: string): boolean {
  return target.kind === 'window' ? computerSession.value?.threadId === threadId : workingTabs.value[threadId] === target.tabId;
}

function LastView({ target, threadId }: { target: Worked; threadId: string }) {
  return target.kind === 'window' ? (
    <LastWindowCard threadId={threadId} appName={appName(target.bundleId)} windowId={target.windowId} image={target.image} />
  ) : (
    <LastTabCard threadId={threadId} tabId={target.tabId} image={target.image} />
  );
}

/** What a row's "Last view" cards are for. */
function lastViews(row: PreparedRow, actionsFor: string | undefined): Worked[] {
  if (!actionsFor || row.marks.hidden) {
    return [];
  }

  return row.worked.filter((target) => !(row.isInLastTurn && isLive(target, actionsFor)));
}

/**
 * A row, followed by the last view of what its turn worked in. What the turn under way works in has the live card instead. Only
 * the conversation itself has them: a sub-agent's trace does not.
 */
function RowWithViews({ row, context }: { row: PreparedRow; context: RowContext }) {
  const { actionsFor } = context;

  return (
    <>
      <Row row={row} context={context} />
      {actionsFor && lastViews(row, actionsFor).map((target) => <LastView key={target.key} target={target} threadId={actionsFor} />)}
    </>
  );
}

/** Draws only the rows near the viewport of `scrollRef`. */
function VirtualRows({
  rows,
  scrollRef,
  renderRow
}: {
  rows: PreparedRow[];
  scrollRef: RefObject<HTMLElement | null>;
  renderRow: (row: PreparedRow) => ComponentChildren;
}) {
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    getItemKey: (i) => rows[i].key,
    estimateSize: (i) => estimateRowHeight(rows[i].it),
    gap: ITEM_GAP,
    overscan: 8
  });
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = list.current;
    const reveal = (e: Event) => {
      const index = rows.findIndex((row) => row.it.kind === 'block' && row.it.b.id === (e as CustomEvent<number>).detail);
      if (index >= 0) {
        virtualizer.scrollToIndex(index, { align: 'center' });
      }
    };

    element?.addEventListener(REVEAL_ROW, reveal);

    return () => element?.removeEventListener(REVEAL_ROW, reveal);
  }, [rows, virtualizer]);

  return (
    <div ref={list} data-drawn-rows class="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const row = rows[virtualRow.index];

        return (
          <div
            key={row.key}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            class="absolute inset-x-0 top-0 flex flex-col gap-3"
            style={{ transform: `translateY(${virtualRow.start}px)` }}
            data-side-chat-index={row.sideChatIndex}
            data-side-chat-label={row.sideChatLabel}
          >
            {renderRow(row)}
          </div>
        );
      })}
    </div>
  );
}

export const Blocks = memo(function Blocks({ st, status, onRewind, onFork, threadId, actionsFor = threadId, scrollRef, keepsLines = false }: BlocksProps) {
  const persona = personaName();
  const { lastPlanId, turnEnds, rows } = useMemo(() => {
    // An agent's own chat has nothing to quote back: the user speaks in the main one.
    const replyQuotes = keepsLines ? undefined : chatSlots.transcript?.findReplyQuotes?.(st.blocks, persona);

    return prepareRows(st.blocks, keepsLines, replyQuotes);
  }, [st.blocks, keepsLines, persona]);
  const isVirtual = !!scrollRef && rows.length >= VIRTUALIZE_THRESHOLD;
  // Hidden rows draw nothing, so they must not take a slot: each one would still add a gap.
  const shownRows = useMemo(() => (isVirtual ? rows.filter((row) => !row.marks.hidden) : rows), [rows, isVirtual]);

  const renderRow = (row: PreparedRow) => {
    const isLast = row === rows[rows.length - 1];
    const context = { status, isLast, lastPlanId, turnEnds, threadId, actionsFor, keepsLines, onRewind, onFork };

    return <RowWithViews key={row.key} row={row} context={context} />;
  };

  const cardedShots = new Set(rows.flatMap((row) => lastViews(row, actionsFor)).flatMap((target) => target.imageBlockId ?? []));

  if (isVirtual) {
    return (
      <CardedShots.Provider value={cardedShots}>
        <VirtualRows rows={shownRows} scrollRef={scrollRef} renderRow={renderRow} />
      </CardedShots.Provider>
    );
  }

  return (
    <CardedShots.Provider value={cardedShots}>
      {rows.map((row) =>
        row.it.kind === 'block' && row.it.b.kind === 'user' ? (
          renderRow(row)
        ) : (
          <div key={row.key} class="contents" data-side-chat-index={row.sideChatIndex} data-side-chat-label={row.sideChatLabel}>
            {renderRow(row)}
          </div>
        )
      )}
    </CardedShots.Provider>
  );
});
