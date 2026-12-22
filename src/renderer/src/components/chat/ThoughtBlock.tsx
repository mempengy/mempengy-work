import { thoughtSummary, type Block } from '../../../../shared/transcript'
import { useElapsed } from './use-elapsed'
import { useContext } from 'preact/hooks'
import { tokensLabel } from '@/tool-drafts'
import { Stream } from './Stream'
import { WorkLog } from './enter'

export function ThoughtBlock({ b }: { b: Extract<Block, { kind: 'thought' }> }) {
  const workLog = useContext(WorkLog)
  const elapsed = useElapsed(b.startedAt, b.streaming)
  const secs = b.streaming ? elapsed : b.ms ? Math.round(b.ms / 1000) : 0
  if (workLog) {
    // A work log shows the whole thought as it is written: no summary, no fold, no height limit.
    return (
      <div>
        <div class="px-1 pb-1 text-xs font-medium text-muted-foreground/70">{b.streaming ? 'Thinking…' : 'Thought'}{secs >= 1 ? ` · ${secs}s` : ''} · {tokensLabel(b.text.length)}{b.streaming ? ' streamed' : ''}</div>
        <div class="select-text whitespace-pre-wrap border-l-2 pl-3 text-xs leading-relaxed text-muted-foreground">{b.text}</div>
      </div>
    )
  }
  const summary = thoughtSummary(b.text)
  const time = secs >= 1 ? `${secs}s` : undefined
  const label = summary ?? 'Thinking'
  const doneLabel = summary ?? (secs >= 2 ? `Thought for ${secs}s` : 'Thought')
  const meta = b.streaming || summary ? time : undefined
  return <Stream id={b.id} text={b.text} streaming={b.streaming} label={label} doneLabel={doneLabel} meta={meta} followStream={workLog} />
}
