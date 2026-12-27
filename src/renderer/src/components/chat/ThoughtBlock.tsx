import type { Block } from '../../../../shared/transcript';
import { duration } from '@/lib/format';
import { ElapsedTime } from './ElapsedTime';
import { SLOW_STEP_SECONDS } from './step-time';
import { Stream } from './Stream';
import { copy } from '../../../../themes/active';

export function ThoughtBlock({ b }: { b: Extract<Block, { kind: 'thought' }> }) {
  const { thinking, done, duration: thoughtFor } = copy.chat.thought;
  const doneLabel = b.ms && b.ms >= 1500 ? thoughtFor(duration(b.ms)) : done;
  const time = b.streaming ? <ElapsedTime startedAt={b.startedAt} from={SLOW_STEP_SECONDS} /> : undefined;

  return <Stream id={b.id} openKey={`thought:${b.startedAt}`} text={b.text} streaming={b.streaming} label={thinking} doneLabel={doneLabel} meta={time} />;
}
