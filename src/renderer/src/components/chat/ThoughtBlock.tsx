import { thoughtSummary, type Block } from '../../../../shared/transcript'
import { useElapsed } from './use-elapsed'
import { useContext } from 'preact/hooks'
import { Stream } from './Stream'
import { WorkLog } from './enter'

export function ThoughtBlock({ b }: { b: Extract<Block, { kind: 'thought' }> }) {
  const workLog = useContext(WorkLog)
  const elapsed = useElapsed(b.startedAt, b.streaming)
  const secs = b.streaming ? elapsed : b.ms ? Math.round(b.ms / 1000) : 0
  const summary = thoughtSummary(b.text)
  const time = secs >= 1 ? `${secs}s` : undefined
  const label = summary ?? 'Thinking'
  const doneLabel = summary ?? (secs >= 2 ? `Thought for ${secs}s` : 'Thought')
  const meta = b.streaming || summary ? time : undefined
  return <Stream id={b.id} text={b.text} streaming={b.streaming} label={label} doneLabel={doneLabel} meta={meta} followStream={workLog} />
}
