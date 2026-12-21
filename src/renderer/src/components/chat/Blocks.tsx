import { useVirtualizer } from '@tanstack/react-virtual'
import type { RefObject } from 'preact'
import { memo } from 'preact/compat'
import { useMemo } from 'preact/hooks'
import { foldHuddles, groupBlocks, isGroupable, isItemLive, type Item } from '@/groups'
import type { Block, Status, TState } from '../../../../shared/transcript'
import { assertNever } from '../../../../shared/assert-never'
import { A2UISurfaceView } from '../A2UISurfaceView'
import { ShownBlock } from './ShownBlock'
import { ActivityGroup, ToolCard } from './tool-display'
import { AskSummary } from './ask'
import { ApprovalCard } from './approval'
import { UserMsg } from './UserMsg'
import { TextBlock } from './TextBlock'
import { HuddleMarker, HuddleMessage } from '../huddle/HuddleMessages'
import { FoldedHuddle } from '../huddle/FoldedHuddle'
import { huddle as huddleState } from '../../huddle-state'
import { ModelChange } from './ModelChange'
import { PlanCard } from './PlanCard'
import { ThoughtBlock } from './ThoughtBlock'
import { CompactNote } from './CompactNote'
import { ErrorCard } from './ErrorCard'
import { ChangesCard } from './ChangesCard'
import { createSideChat, forkThread } from '@/agent'
import type { ResponseActions } from './TextBlock'

/** One non-user block of the transcript. A new block kind that is not handled here fails the build. */
interface BlockContentProps {
  b: Exclude<Block, { kind: 'user' }>
  status: Status
  /** This is the latest plan in the transcript, the only one that can still be live. */
  livePlan: boolean
  threadId?: string
  sideChatIndex?: number
  actions?: ResponseActions
}

function BlockContent({ b, status, livePlan, threadId, sideChatIndex, actions }: BlockContentProps) {
  switch (b.kind) {
    case 'text':
      return <TextBlock b={b} sideChatIndex={sideChatIndex} actions={actions} />
    case 'huddle_post':
      return <HuddleMessage b={b} />
    case 'huddle_marker':
      return <HuddleMarker b={b} />
    case 'model_change':
      return <ModelChange b={b} />
    case 'tool':
      return <ToolCard b={b} threadId={threadId} />
    case 'plan':
      return <PlanCard b={b} live={livePlan && (status === 'running' || status === 'approval')} stopped={livePlan && (status === 'stopped' || status === 'error')} />
    case 'approval':
      return <ApprovalCard b={b} threadId={threadId} />
    case 'thought':
      return <ThoughtBlock b={b} />
    case 'a2ui':
      return <A2UISurfaceView code={b.surface} className="overflow-auto rounded-lg border bg-card p-4" />
    case 'show':
      return <ShownBlock shown={b.shown} />
    case 'compacted':
      return <CompactNote b={b} />
    case 'ask':
      return <AskSummary b={b} />
    case 'changes':
      return <ChangesCard b={b} threadId={threadId} />
    case 'error':
      return <ErrorCard id={b.id} message={b.message} />
    default:
      return assertNever(b)
  }
}

/** The blocks of a transcript, folded and drawn. The same view serves the conversation and a sub-agent's read-only trace. */
interface BlocksProps {
  st: TState
  status: Status
  onRewind?: (userIndex: number) => void
  onFork?: (userIndex: number, text: string) => void
  threadId?: string
  /** The chat whose responses get the hover row (fork, side chat). Defaults to `threadId`. */
  actionsFor?: string
  /** Scroll container element; enables virtualization once the transcript reaches the threshold. */
  scrollRef?: RefObject<HTMLElement | null>
}

interface PreparedRow {
  key: number
  it: Item
  userIdx: number
  sideChatIndex: number | undefined
  sideChatLabel: string
}

const VIRTUALIZE_THRESHOLD = 40
const ITEM_GAP = 12 // matches gap-3

/** The goal of a huddle the window knows about; empty for one it has forgotten (the row then just says Huddle). */
const huddleGoal = (huddleId: string) => (huddleState.value?.id === huddleId ? huddleState.value.goal : '')

const estimateRowHeight = (it: Item): number => {
  if (it.kind === 'group') return 36
  if (it.kind === 'huddle') return 40
  switch (it.b.kind) {
    case 'user':
      return 64
    case 'text':
      return Math.min(480, Math.max(48, Math.ceil(it.b.text.length / 72) * 24))
    case 'tool':
    case 'thought':
    case 'model_change':
    case 'compacted':
    case 'huddle_marker':
      return 36
    case 'huddle_post':
      return 64
    case 'changes':
      return 120
    case 'plan':
    case 'approval':
    case 'ask':
    case 'error':
      return 140
    case 'a2ui':
      return 220
    case 'show':
      return it.b.shown.height ?? 360
    default:
      return assertNever(it.b)
  }
}

export const Blocks = memo(function Blocks({ st, status, onRewind, onFork, threadId, actionsFor = threadId, scrollRef }: BlocksProps) {
  const busy = status === 'running' || status === 'approval'
  const { lastPlanId, turnEnds, rows } = useMemo(() => {
    let planId: number | undefined
    let users = 0
    const ends = new Map<number, { text: string; at?: number }>()
    let texts: Extract<Block, { kind: 'text' }>[] = []
    const flush = () => {
      const last = texts[texts.length - 1]
      if (last) ends.set(last.id, { text: texts.map((t) => t.text).join('\n\n'), at: last.at })
      texts = []
    }
    for (const b of st.blocks) {
      if (b.kind === 'plan') planId = b.id
      if (b.kind === 'user') {
        users++
        flush()
      } else if (b.kind === 'text') texts.push(b)
    }
    flush()
    const grouped = foldHuddles(groupBlocks(st.blocks))
    let userIdx = -1
    const prepared: PreparedRow[] = []
    for (const it of grouped) {
      if (it.kind === 'block' && it.b.kind === 'approval' && it.b.status === 'approved') continue
      const sideChatIndex = userIdx >= 0 && userIdx < users - 1 ? userIdx + 1 : undefined
      const sideChatLabel = sideChatIndex === undefined ? 'Chat history' : `Assistant response ${sideChatIndex}`
      if (it.kind === 'block' && it.b.kind === 'user') userIdx++
      prepared.push({
        key: it.kind === 'block' ? it.b.id : it.id,
        it,
        userIdx,
        sideChatIndex,
        sideChatLabel
      })
    }
    return { lastPlanId: planId, turnEnds: ends, rows: prepared }
  }, [st.blocks])

  const virtualize = !!scrollRef && rows.length >= VIRTUALIZE_THRESHOLD
  const virtualizer = useVirtualizer({
    count: virtualize ? rows.length : 0,
    getScrollElement: () => scrollRef?.current ?? null,
    getItemKey: (i) => rows[i].key,
    estimateSize: (i) => estimateRowHeight(rows[i].it),
    gap: ITEM_GAP,
    overscan: 8
  })

  // Inside a folded huddle the items render as they would in the chat, without the user's message actions (there are none inside).
  const renderFolded = (items: Item[]) =>
    items.map((x) =>
      x.kind === 'group' ? (
        <ActivityGroup key={x.id} items={x.items} active={false} threadId={threadId} />
      ) : x.kind === 'block' && x.b.kind !== 'user' ? (
        <BlockContent key={x.b.id} b={x.b} status={status} livePlan={false} threadId={threadId} />
      ) : null
    )

  const renderRow = (row: PreparedRow, idx: number) => {
    const { it, userIdx, sideChatIndex, sideChatLabel } = row
    const active = idx === rows.length - 1 && status === 'running'
    if (it.kind === 'group') {
      return <ActivityGroup items={it.items} active={active} threadId={threadId} />
    }
    if (it.kind === 'huddle') {
      return <FoldedHuddle key={row.key} goal={huddleGoal(it.huddleId)} messages={it.messages} body={() => renderFolded(it.items)} />
    }
    const b = it.b
    if (isGroupable(b) && (active || isItemLive(b))) {
      return <ActivityGroup items={[b]} active={active} threadId={threadId} />
    }
    if (b.kind === 'user') {
      return <UserMsg key={row.key} id={b.id} text={b.text} attachments={b.attachments} at={b.at} busy={busy} sideChatIndex={userIdx} onRewind={onRewind ? () => onRewind(userIdx) : undefined} onFork={onFork ? () => onFork(userIdx, b.text) : undefined} />
    }
    const end = b.kind === 'text' ? turnEnds.get(b.id) : undefined
    const turn = userIdx + 1
    const actions: ResponseActions | undefined = end && actionsFor ? {
      ...end,
      busy,
      onFork: () => void forkThread(actionsFor, sideChatIndex),
      onSideChat: () => void createSideChat(actionsFor, { type: 'chat', label: `Assistant response ${turn}`, quote: end.text }, sideChatIndex)
    } : undefined
    return <BlockContent b={b} status={status} livePlan={b.id === lastPlanId} threadId={threadId} sideChatIndex={sideChatIndex} actions={actions} />
  }

  if (virtualize) {
    return (
      <div class="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
        {virtualizer.getVirtualItems().map((vRow) => {
          const row = rows[vRow.index]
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
              {renderRow(row, vRow.index)}
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <>
      {rows.map((row, idx) => (
        row.it.kind === 'block' && row.it.b.kind === 'user' ? (
          renderRow(row, idx)
        ) : (
          <div key={row.key} class="contents" data-side-chat-index={row.sideChatIndex} data-side-chat-label={row.sideChatLabel}>
            {renderRow(row, idx)}
          </div>
        )
      ))}
    </>
  )
})
