import { useVirtualizer } from '@tanstack/react-virtual';
import type { RefObject } from 'preact';
import { memo } from 'preact/compat';
import { useMemo } from 'preact/hooks';
import { groupBlocks, isGroupable, isItemLive, type Item } from '@/groups';
import type { Block, Status, TState } from '../../../../shared/transcript';
import { assertNever } from '../../../../shared/assert-never';
import { A2UISurfaceView } from '../A2UISurfaceView';
import { ShownBlock } from './ShownBlock';
import { ActivityGroup, ToolCard } from './tool-display';
import { AskSummary } from './ask';
import { ApprovalCard } from './ApprovalCard';
import { UserMsg } from './UserMsg';
import { TextBlock } from './TextBlock';
import { HuddleMarker, HuddleMessage, HuddleNote, type HuddleStats } from '../../huddle/components/huddle-messages';
import { huddleNoteText, isHuddleEcho, isHuddleLine } from '../../../../shared/huddle/lines';
import { ModelChange } from './ModelChange';
import { PlanCard } from './PlanCard';
import { ThoughtBlock } from './ThoughtBlock';
import { CompactNote } from './CompactNote';
import { ErrorCard } from './ErrorCard';
import { ChangesCard } from './ChangesCard';
import { createSideChat, forkThread } from '@/agent';
import type { ResponseActions } from './TextBlock';
import { copy } from '../../../../themes/active';

/** One non-user block of the transcript. A new block kind that is not handled here fails the build. */
interface BlockContentProps {
  b: Exclude<Block, { kind: 'user' }>;
  status: Status;
  /** This is the latest plan in the transcript, the only one that can still be live. */
  livePlan: boolean;
  threadId?: string;
  sideChatIndex?: number;
  actions?: ResponseActions;
  /** The facilitator's name above its text is left out: its thinking or tools just above already carry it. */
  hideHeader?: boolean;
  continued?: boolean;
  huddleStats?: HuddleStats;
}

function BlockContent({ b, status, livePlan, threadId, sideChatIndex, actions, hideHeader, continued, huddleStats }: BlockContentProps) {
  switch (b.kind) {
    case 'text':
      return <TextBlock b={b} sideChatIndex={sideChatIndex} actions={actions} hideHeader={hideHeader} />;
    case 'huddle_post':
      return <HuddleMessage b={b} continued={continued} />;
    case 'huddle_marker':
      return <HuddleMarker b={b} stats={huddleStats} />;
    case 'model_change':
      return <ModelChange b={b} />;
    case 'tool':
      return <ToolCard b={b} threadId={threadId} />;
    case 'plan':
      return (
        <PlanCard b={b} live={livePlan && (status === 'running' || status === 'approval')} stopped={livePlan && (status === 'stopped' || status === 'error')} />
      );
    case 'approval':
      return <ApprovalCard b={b} threadId={threadId} />;
    case 'thought':
      return <ThoughtBlock b={b} />;
    case 'a2ui':
      return <A2UISurfaceView code={b.surface} className="overflow-auto rounded-lg border bg-card p-4" />;
    case 'show':
      return <ShownBlock shown={b.shown} />;
    case 'compacted':
      return <CompactNote b={b} />;
    case 'ask':
      return <AskSummary b={b} />;
    case 'changes':
      return <ChangesCard b={b} threadId={threadId} />;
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
  /** An expert's own chat: the huddle's messages to it are what it answers, so they are drawn as messages, not left out. */
  huddleLines?: boolean;
}

interface PreparedRow {
  key: number;
  it: Item;
  userIdx: number;
  sideChatIndex: number | undefined;
  sideChatLabel: string;
  /** During a huddle: this row is the facilitator's thinking, tools or words, and it comes right after someone else's row, so it says whose it is. */
  lead?: boolean;
  /** The facilitator's row follows another of its own rows: the name is not repeated. */
  cont?: boolean;
  /** A huddle message right after another from the same member: the avatar and name are not repeated. */
  continued?: boolean;
  /** Facilitator thinking and tool calls inside a huddle: not drawn here, shown in the moderator's trace. */
  hidden?: boolean;
  /** On a huddle marker: the huddle so far (start) or in all (end). */
  huddleStats?: HuddleStats;
}

const VIRTUALIZE_THRESHOLD = 40;
const ITEM_GAP = 12; // matches gap-3

const estimateRowHeight = (it: Item): number => {
  if (it.kind === 'group') {
    return 36;
  }

  switch (it.b.kind) {
    case 'user':
      return 64;
    case 'text':
      return Math.min(480, Math.max(48, Math.ceil(it.b.text.length / 72) * 24));
    case 'tool':
    case 'thought':
    case 'model_change':
    case 'compacted':
    case 'huddle_marker':
      return 36;
    case 'huddle_post':
      return 64;
    case 'changes':
      return 120;
    case 'plan':
    case 'approval':
    case 'ask':
    case 'error':
      return 140;
    case 'a2ui':
      return 220;
    case 'show':
      return it.b.shown.height ?? 360;
    default:
      return assertNever(it.b);
  }
};

export const Blocks = memo(function Blocks({ st, status, onRewind, onFork, threadId, actionsFor = threadId, scrollRef, huddleLines = false }: BlocksProps) {
  const busy = status === 'running' || status === 'approval';
  const { lastPlanId, turnEnds, rows } = useMemo(() => {
    let planId: number | undefined;
    let users = 0;
    const ends = new Map<number, { text: string; at?: number }>();
    let texts: Extract<Block, { kind: 'text' }>[] = [];
    const flush = () => {
      const last = texts[texts.length - 1];
      if (last) {
        ends.set(last.id, { text: texts.map((block) => block.text).join('\n\n'), at: last.at });
      }

      texts = [];
    };

    for (const block of st.blocks) {
      if (block.kind === 'plan') {
        planId = block.id;
      }

      if (block.kind === 'user') {
        users++;
        flush();
      } else if (block.kind === 'text') {
        texts.push(block);
      }
    }

    flush();
    const grouped = groupBlocks(st.blocks);
    let userIdx = -1;
    const prepared: PreparedRow[] = [];
    let inHuddle = false;
    let facilitatorBefore = false;
    let lastFrom: string | null = null;
    let startTs: number | undefined;
    let posts = 0;
    const speakers = new Set<string>();
    for (const it of grouped) {
      if (it.kind === 'block' && it.b.kind === 'approval' && it.b.status === 'approved') {
        continue;
      }

      const sideChatIndex = userIdx >= 0 && userIdx < users - 1 ? userIdx + 1 : undefined;
      const sideChatLabel = sideChatIndex === undefined ? copy.chat.history.label : copy.chat.history.sideResponse(sideChatIndex);
      if (it.kind === 'block' && it.b.kind === 'user') {
        userIdx++;
      }

      // Whose is a row inside a huddle? The facilitator's thinking and tool calls are its own business: the band leaves them out and the
      // moderator's trace shows them. Its words are a message like any member's.
      let lead = false;
      let cont = false;
      let hidden = false;
      let continued = false;
      let huddleStats: HuddleStats | undefined;
      if (it.kind === 'block' && it.b.kind === 'huddle_marker') {
        inHuddle = it.b.at === 'start';
        if (inHuddle) {
          startTs = it.b.ts;
          posts = 0;
          speakers.clear();
        } else {
          huddleStats = { posts, experts: speakers.size, ms: startTs && it.b.ts ? it.b.ts - startTs : undefined };
        }
      }

      if (inHuddle && it.kind === 'block') {
        if (it.b.kind === 'huddle_post') {
          posts++;
          speakers.add(String(it.b.from));
        } else if (it.b.kind === 'text') {
          posts++;
        }
      }

      const isEcho = it.kind === 'block' && it.b.kind === 'user' && isHuddleLine(it.b.text);
      const isWork = it.kind === 'group' || (it.kind === 'block' && isGroupable(it.b));
      if (inHuddle && isWork) {
        hidden = true;
      } else if (isEcho && !huddleLines && it.kind === 'block' && it.b.kind === 'user' && isHuddleEcho(it.b.text)) {
        hidden = true;
      } // drawn as nothing
      else if (!isEcho) {
        const speaker = inHuddle && it.kind === 'block' && it.b.kind === 'text';
        if (speaker) {
          lead = !facilitatorBefore;
          cont = facilitatorBefore;
        }

        facilitatorBefore = speaker;
        const from = it.kind === 'block' && it.b.kind === 'huddle_post' ? String(it.b.from) : null;
        continued = from !== null && from === lastFrom;
        lastFrom = from;
      }

      prepared.push({
        key: it.kind === 'block' ? it.b.id : it.id,
        it,
        userIdx,
        sideChatIndex,
        sideChatLabel,
        lead,
        cont,
        continued,
        hidden,
        huddleStats
      });
    }

    return { lastPlanId: planId, turnEnds: ends, rows: prepared };
  }, [st.blocks, huddleLines]);

  const virtualize = !!scrollRef && rows.length >= VIRTUALIZE_THRESHOLD;
  // Hidden rows draw nothing, so they must not take a slot: each one would still add a gap.
  const shownRows = useMemo(() => (virtualize ? rows.filter((row) => !row.hidden) : rows), [rows, virtualize]);
  const virtualizer = useVirtualizer({
    count: virtualize ? shownRows.length : 0,
    getScrollElement: () => scrollRef?.current ?? null,
    getItemKey: (i) => shownRows[i].key,
    estimateSize: (i) => estimateRowHeight(shownRows[i].it),
    gap: ITEM_GAP,
    overscan: 8
  });

  const renderRow = (row: PreparedRow, idx: number) => {
    const { it, userIdx, sideChatIndex } = row;
    const active = idx === rows.length - 1 && status === 'running';
    if (row.hidden) {
      return null;
    }

    if (it.kind === 'group') {
      return <ActivityGroup items={it.items} active={active} threadId={threadId} />;
    }

    const block = it.b;
    if (isGroupable(block) && (active || isItemLive(block))) {
      return <ActivityGroup items={[block]} active={active} threadId={threadId} />;
    }

    // An expert's own trace is its whole conversation: the huddle's messages to it are what it answers, so they are shown.
    if (block.kind === 'user' && isHuddleLine(block.text) && !huddleLines) {
      return isHuddleEcho(block.text) ? null : <HuddleNote text={huddleNoteText(block.text)} />;
    }

    if (block.kind === 'user') {
      return (
        <UserMsg
          key={row.key}
          id={block.id}
          text={block.text}
          attachments={block.attachments}
          at={block.at}
          replyTo={block.replyTo}
          busy={busy}
          sideChatIndex={userIdx}
          onRewind={onRewind ? () => onRewind(userIdx) : undefined}
          onFork={onFork ? () => onFork(userIdx, block.text) : undefined}
        />
      );
    }

    const end = block.kind === 'text' ? turnEnds.get(block.id) : undefined;
    const turn = userIdx + 1;
    const actions: ResponseActions | undefined =
      end && actionsFor
        ? {
            ...end,
            busy,
            onFork: () => void forkThread(actionsFor, sideChatIndex),
            onSideChat: () => void createSideChat(actionsFor, { type: 'chat', label: copy.chat.history.response(turn), quote: end.text }, sideChatIndex)
          }
        : undefined;

    return (
      <BlockContent
        b={block}
        status={status}
        livePlan={block.id === lastPlanId}
        threadId={threadId}
        sideChatIndex={sideChatIndex}
        actions={actions}
        hideHeader={row.cont}
        continued={row.continued}
        huddleStats={row.huddleStats}
      />
    );
  };

  if (virtualize) {
    return (
      <div class="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
        {virtualizer.getVirtualItems().map((vRow) => {
          const row = shownRows[vRow.index];

          return (
            <div
              key={row.key}
              data-index={vRow.index}
              ref={virtualizer.measureElement}
              class="absolute inset-x-0 top-0"
              style={{ transform: `translateY(${vRow.start}px)` }}
              data-side-chat-index={row.sideChatIndex}
              data-side-chat-label={row.sideChatLabel}
            >
              {renderRow(row, rows.indexOf(row))}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <>
      {rows.map((row, idx) =>
        row.it.kind === 'block' && row.it.b.kind === 'user' ? (
          renderRow(row, idx)
        ) : (
          <div key={row.key} class="contents" data-side-chat-index={row.sideChatIndex} data-side-chat-label={row.sideChatLabel}>
            {renderRow(row, idx)}
          </div>
        )
      )}
    </>
  );
});
