import { usePaneId } from '@/pane-context';
import type { RefObject } from 'react';
import { memo, useMemo, useRef } from 'react';
import { Info } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useEnter } from './enter';
import { isGroupable, isItemLive } from '@/groups';
import { isSameRow, prepareRows, type PreparedRow, type TurnEnd, type Worked } from './block-rows';
import { isPlanApproval, type Block, type Status, type TState } from '@mempengy/shared/transcript';
import { assertNever } from '@mempengy/shared/assert-never';
import { VirtualRows } from './virtual-rows';
import { ActivityGroup } from './activity-group';
import { ToolCard } from './tool-display';
import { AskSummary } from './ask';
import { PlanApprovalCard } from './PlanApprovalCard';
import { ApprovalCard } from './ApprovalCard';
import { UserMsg } from './UserMsg';
import { CommentAskRow } from './CommentAskRow';
import { askedComment } from '@mempengy/shared/comment-asks';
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
import { CardedShots } from './carded-shots';
import { createSideChat, forkThread } from '@/agent';
import { isSettledBlock } from '@/session-progress';
import type { ResponseActions } from './TextBlock';
import { copy } from '@mempengy/themes/active';

/** The blocks only a feature adds, and draws: see `chatSlots.transcript`. */
type FeatureKind = 'feature';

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

/** What a feature's tool showed in the chat, drawn by the feature; nothing when the feature is not there to draw it. */
function ChatView({ feature, payload }: { feature: string; payload: string }) {
  const View = chatSlots.chatViews?.[feature];

  return View ? <View payload={payload} /> : null;
}

/** What the app has to tell the person about their files, such as work that could not be saved. */
function Notice({ b }: { b: Extract<Block, { kind: 'notice' }> }) {
  return (
    <div className={cn(useEnter(b.id, 'enter-soft'), 'flex items-start gap-2 py-1 text-xs text-muted-foreground')} role="note">
      <Info size={13} className="mt-0.5 shrink-0" />
      <span className="min-w-0 whitespace-pre-line break-words">{b.message}</span>
    </div>
  );
}

/** The blocks that need nothing but themselves. */
function PlainContent({
  b
}: {
  b: Extract<Block, { kind: 'model_change' | 'build_fallback' | 'wake' | 'thought' | 'chat_view' | 'compacted' | 'notice' | 'error' }>;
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
    case 'chat_view':
      return <ChatView feature={b.feature} payload={b.payload} />;
    case 'compacted':
      return <CompactNote b={b} />;
    case 'notice':
      return <Notice b={b} />;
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

/** What drawing a row needs, beside the row. Only what this row reads, so that a row whose context did not change is not drawn again. */
interface RowContext {
  status: Status;
  isLast: boolean;
  /** The row is the latest plan, the only one that can still be live. */
  isLatestPlan: boolean;
  /** The words of the turn this row ends, when it is the last text of one. */
  turnEnd: TurnEnd | undefined;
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
      isSettled={isSettledBlock(context.threadId ?? context.actionsFor, block.id)}
      onRewind={onRewind ? () => onRewind(userIdx) : undefined}
      onFork={onFork ? () => onFork(userIdx, block.text) : undefined}
    />
  );
}

/** The hover actions of the response that ends a turn. */
function responseActions(row: PreparedRow, block: Block, context: RowContext): ResponseActions | undefined {
  const { actionsFor } = context;
  const end = block.kind === 'text' ? context.turnEnd : undefined;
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
  if (block.kind === 'feature') {
    return null;
  }

  return (
    <BlockContent
      b={block}
      status={status}
      livePlan={context.isLatestPlan}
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
  return target.view.isLive(threadId, target);
}

function LastView({ target, threadId }: { target: Worked; threadId: string }) {
  return <target.view.LastView threadId={threadId} target={target} />;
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
const RowWithViews = memo(function RowWithViews({ row, context }: { row: PreparedRow; context: RowContext }) {
  const { actionsFor } = context;

  return (
    <>
      <Row row={row} context={context} />
      {actionsFor && lastViews(row, actionsFor).map((target) => <LastView key={target.key} target={target} threadId={actionsFor} />)}
    </>
  );
}, isSameRowAndContext);

const isSameTurnEnd = (left?: TurnEnd, right?: TurnEnd) => left === right || (!!left && !!right && left.text === right.text && left.at === right.at);

/** Whether a row draws the same as before. The callbacks are stable wrappers (see `Blocks`), so they are not compared. */
function isSameRowAndContext(previous: { row: PreparedRow; context: RowContext }, next: { row: PreparedRow; context: RowContext }): boolean {
  const left = previous.context;
  const right = next.context;

  return (
    isSameRow(previous.row, next.row) &&
    left.status === right.status &&
    left.isLast === right.isLast &&
    left.isLatestPlan === right.isLatestPlan &&
    isSameTurnEnd(left.turnEnd, right.turnEnd) &&
    left.threadId === right.threadId &&
    left.actionsFor === right.actionsFor &&
    left.keepsLines === right.keepsLines &&
    !left.onRewind === !right.onRewind &&
    !left.onFork === !right.onFork
  );
}

export const Blocks = memo(function Blocks({ st, status, onRewind, onFork, threadId, actionsFor = threadId, scrollRef, keepsLines = false }: BlocksProps) {
  const persona = personaName();
  const paneId = usePaneId();
  const { lastPlanId, turnEnds, rows } = useMemo(() => {
    // An agent's own chat has nothing to quote back: the user speaks in the main one.
    const replyQuotes = keepsLines ? undefined : chatSlots.transcript?.findReplyQuotes?.(st.blocks, persona);

    return prepareRows(st.blocks, keepsLines, replyQuotes);
  }, [st.blocks, keepsLines, persona]);
  const isVirtual = !!scrollRef && rows.length >= VIRTUALIZE_THRESHOLD;
  // Hidden rows draw nothing, so they must not take a slot: each one would still add a gap.
  const shownRows = useMemo(() => (isVirtual ? rows.filter((row) => !row.marks.hidden) : rows), [rows, isVirtual]);

  // Rows are drawn again only when they change, so they are given wrappers that always call the newest callbacks.
  const latest = useRef({ onRewind, onFork });
  latest.current = { onRewind, onFork };
  const stableRewind = useMemo(() => (userIndex: number) => latest.current.onRewind?.(userIndex), []);
  const stableFork = useMemo(() => (userIndex: number, text: string) => latest.current.onFork?.(userIndex, text), []);

  const renderRow = (row: PreparedRow) => {
    const isLast = row === rows[rows.length - 1];
    const blockId = row.it.kind === 'block' ? row.it.b.id : undefined;
    const context: RowContext = {
      status,
      isLast,
      isLatestPlan: blockId !== undefined && blockId === lastPlanId,
      turnEnd: blockId === undefined ? undefined : turnEnds.get(blockId),
      threadId,
      actionsFor,
      keepsLines,
      onRewind: onRewind ? stableRewind : undefined,
      onFork: onFork ? stableFork : undefined
    };

    return <RowWithViews key={row.key} row={row} context={context} />;
  };

  // Heights are kept per split pane too: the same chat in a narrower pane has taller rows.
  const transcriptKey = `${paneId ?? ''} ${actionsFor ?? threadId}`;
  const cardedIds = rows.flatMap((row) => lastViews(row, actionsFor)).flatMap((target) => target.imageBlockId ?? []);
  // The same set while it holds the same ids, so the rows that read it are not all drawn again.
  const cardedKey = cardedIds.join(',');
  // oxlint-disable-next-line react/exhaustive-deps -- `cardedKey` stands for `cardedIds`
  const cardedShots = useMemo(() => new Set(cardedIds), [cardedKey]);

  if (isVirtual) {
    return (
      <CardedShots.Provider value={cardedShots}>
        <VirtualRows rows={shownRows} scrollRef={scrollRef} renderRow={renderRow} transcriptKey={transcriptKey} />
      </CardedShots.Provider>
    );
  }

  return (
    <CardedShots.Provider value={cardedShots}>
      {rows.map((row) =>
        row.it.kind === 'block' && row.it.b.kind === 'user' ? (
          renderRow(row)
        ) : (
          <div key={row.key} className="contents" data-side-chat-index={row.sideChatIndex} data-side-chat-label={row.sideChatLabel}>
            {renderRow(row)}
          </div>
        )
      )}
    </CardedShots.Provider>
  );
});
