import type { Block } from '../../../../shared/transcript';
import { useElapsed } from './use-elapsed';
import { Stream } from './Stream';
import { copy } from '../../../../themes/active';

export function ThoughtBlock({ b }: { b: Extract<Block, { kind: 'thought' }> }) {
  const elapsed = useElapsed(b.startedAt, b.streaming);
  const finishedSecs = b.ms ? Math.round(b.ms / 1000) : 0;
  const secs = b.streaming ? elapsed : finishedSecs;
  const time = secs >= 1 ? copy.common.seconds(secs) : undefined;
  const label = copy.chat.thought.thinking;
  const doneLabel = secs >= 2 ? copy.chat.thought.duration(secs) : copy.chat.thought.done;
  const meta = b.streaming ? time : undefined;

  return <Stream id={b.id} text={b.text} streaming={b.streaming} label={label} doneLabel={doneLabel} meta={meta} />;
}
