import { groupBlocks } from '@/groups'
import type { Block, Status, TState } from '../../../../shared/transcript'
import { assertNever } from '../../../../shared/assert-never'
import { A2UISurfaceView } from '../A2UISurfaceView'
import { ToolCard, ToolGroup } from './tool-display'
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

/** One non-user block of the transcript. A new block kind that is not handled here fails the build. */
interface BlockContentProps {
  b: Exclude<Block, { kind: 'user' }>
  status: Status
  /** This is the latest plan in the transcript, the only one that can still be live. */
  livePlan: boolean
  threadId?: string
  sideChatIndex?: number
}

function BlockContent({ b, status, livePlan, threadId, sideChatIndex }: BlockContentProps) {
  switch (b.kind) {
    case 'text':
      return <TextBlock b={b} sideChatIndex={sideChatIndex} />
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
}

export function Blocks({ st, status, onRewind, onFork, threadId }: BlocksProps) {
  const lastPlanId = [...st.blocks].reverse().find((b) => b.kind === 'plan')?.id
  const busy = status === 'running' || status === 'approval'
  const userTotal = st.blocks.filter((b) => b.kind === 'user').length
  let userIdx = -1
  return (
    <>
      {groupBlocks(st.blocks).map((it) => {
        const sideChatIndex = userIdx >= 0 && userIdx < userTotal - 1 ? userIdx + 1 : undefined
        const sideChatLabel = sideChatIndex === undefined ? 'Chat history' : `Assistant response ${sideChatIndex}`
        if (it.kind === 'group') return <div key={it.id} class="contents" data-side-chat-index={sideChatIndex} data-side-chat-label={sideChatLabel}><ToolGroup tools={it.tools} threadId={threadId} /></div>
        const b = it.b
        if (b.kind === 'approval' && b.status === 'approved') return null
        if (b.kind === 'user') {
          const idx = ++userIdx
          return <UserMsg key={b.id} id={b.id} text={b.text} attachments={b.attachments} at={b.at} busy={busy} sideChatIndex={idx} onRewind={onRewind ? () => onRewind(idx) : undefined} onFork={onFork ? () => onFork(idx, b.text) : undefined} />
        }
        const content = <BlockContent b={b} status={status} livePlan={b.id === lastPlanId} threadId={threadId} sideChatIndex={sideChatIndex} />
        return <div key={b.id} class="contents" data-side-chat-index={sideChatIndex} data-side-chat-label={sideChatLabel}>{content}</div>
      })}
    </>
  )
}
