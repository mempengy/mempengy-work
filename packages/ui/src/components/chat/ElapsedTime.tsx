import { duration } from '@/lib/format';
import { useElapsed } from './use-elapsed';

export function StepTime({ ms }: { ms: number }) {
  return <span className="shrink-0 text-xs tabular-nums text-muted-foreground/70">{duration(ms)}</span>;
}

/** A clock that runs since `startedAt`. It stays hidden for the first `from` seconds. */
export function ElapsedTime({ startedAt, from = 1 }: { startedAt?: number; from?: number }) {
  const seconds = useElapsed(startedAt, true);

  return seconds >= from ? <StepTime ms={seconds * 1000} /> : null;
}
