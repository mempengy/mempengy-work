import { memo } from 'preact/compat'
import { useMemo } from 'preact/hooks'
import { groupBlocks } from '@/groups'
import type { Block, Status, TState } from '../../../../shared/transcript'
import { assertNever } from '../../../../shared/assert-never'
import { A2UISurfaceView } from '../A2UISurfaceView'
import { ActivityGroup, ToolCard } from './tool-display'
import { AskSummary } from './ask'
import { ApprovalCard } from './approval'
import { UserMsg } from './UserMsg'
import { TextBlock } from './TextBlock'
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
}

export const Blocks = memo(function Blocks({ st, status, onRewind, onFork, threadId, actionsFor = threadId }: BlocksProps) {
  const busy = status === 'running' || status === 'approval'
  const { lastPlanId, userTotal, turnEnds, grouped } = useMemo(() => {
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
    return { lastPlanId: planId, userTotal: users, turnEnds: ends, grouped: groupBlocks(st.blocks) }
  }, [st.blocks])
  let userIdx = -1
  return (
    <>
      {grouped.map((it, idx) => {
        const sideChatIndex = userIdx >= 0 && userIdx < userTotal - 1 ? userIdx + 1 : undefined
        const sideChatLabel = sideChatIndex === undefined ? 'Chat history' : `Assistant response ${sideChatIndex}`
        if (it.kind === 'group') {
          const active = idx === grouped.length - 1 && status === 'running'
          return (
            <div key={it.id} class="contents" data-side-chat-index={sideChatIndex} data-side-chat-label={sideChatLabel}>
              <ActivityGroup items={it.items} active={active} threadId={threadId} />
            </div>
          )
        }
        const b = it.b
        if (b.kind === 'approval' && b.status === 'approved') return null
        if (b.kind === 'user') {
          const idx = ++userIdx
          return <UserMsg key={b.id} id={b.id} text={b.text} attachments={b.attachments} at={b.at} busy={busy} sideChatIndex={idx} onRewind={onRewind ? () => onRewind(idx) : undefined} onFork={onFork ? () => onFork(idx, b.text) : undefined} />
        }
        const end = b.kind === 'text' ? turnEnds.get(b.id) : undefined
        const turn = userIdx + 1
        const actions: ResponseActions | undefined = end && actionsFor ? {
          ...end,
          busy,
          onFork: () => void forkThread(actionsFor, sideChatIndex),
          onSideChat: () => void createSideChat(actionsFor, { type: 'chat', label: `Assistant response ${turn}`, quote: end.text }, sideChatIndex)
        } : undefined
        const content = <BlockContent b={b} status={status} livePlan={b.id === lastPlanId} threadId={threadId} sideChatIndex={sideChatIndex} actions={actions} />
        return <div key={b.id} class="contents" data-side-chat-index={sideChatIndex} data-side-chat-label={sideChatLabel}>{content}</div>
      })}
    </>
  )
})
