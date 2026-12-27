import { useEffect, useState } from 'preact/hooks';

/** Elapsed whole seconds since `startedAt`, ticking once per second while `active`. */
export function useElapsed(startedAt: number | undefined, active: boolean) {
  const calc = () => (startedAt ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) : 0);
  const [secs, setSecs] = useState(calc);
  useEffect(() => {
    if (!active || !startedAt) {
      return;
    }

    setSecs(calc());
    const timer = setInterval(() => setSecs(calc()), 1000);

    return () => clearInterval(timer);
    // oxlint-disable-next-line react/exhaustive-deps -- `calc` only reads `startedAt`, which is listed
  }, [active, startedAt]);

  return secs;
}
