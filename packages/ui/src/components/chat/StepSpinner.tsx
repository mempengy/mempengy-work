import { Loader2 } from 'lucide-preact';
import { useState } from 'preact/hooks';

const TURN_MS = 1000; // as long as `animate-spin` takes

/** At the end of a step that is not done. All of them turn together, whenever each one appeared, so several read as one group. */
export function StepSpinner() {
  const [offset] = useState(() => Date.now() % TURN_MS);

  return <Loader2 size={13} class="shrink-0 animate-spin text-primary" style={{ animationDelay: `-${offset}ms` }} />;
}
