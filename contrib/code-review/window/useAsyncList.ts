import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';

const MAX_AGE_MS = 60_000;
const answers = new Map<string, { items: unknown[]; at: number }>();
const listVersion = signal(0);

/** Forgets every remembered list and forces mounted lists to reload, e.g. when an account is connected, added, or disconnected. */
export function forgetAsyncLists(): void {
  answers.clear();
  listVersion.value += 1;
}

/**
 * Runs a loader whenever its inputs change, drops the answer of a run that was replaced, and reports whether one is in flight.
 * The inputs must be plain values: they are compared by their JSON, so a new array with the same contents does not run it again.
 */
export function useAsyncList<Item>(load: (() => Promise<Item[]>) | null, inputs: readonly unknown[], cacheKey?: string): { items: Item[]; isLoading: boolean } {
  const key = JSON.stringify(inputs);
  const version = listVersion.value;
  const remembered = cacheKey ? answers.get(`${cacheKey}:${key}`) : undefined;
  const [items, setItems] = useState<Item[]>((remembered?.items as Item[] | undefined) ?? []);
  const [isLoading, setIsLoading] = useState(false);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    const loader = loadRef.current;
    if (!loader) {
      setItems([]);

      return;
    }

    // What was loaded a moment ago shows at once; a newer answer replaces it if the old one is stale.
    const known = cacheKey ? answers.get(`${cacheKey}:${key}`) : undefined;
    if (known) {
      setItems(known.items as Item[]);
      if (Date.now() - known.at < MAX_AGE_MS) {
        return;
      }
    }

    let isCancelled = false;
    setIsLoading(true);
    void loader()
      .then((loaded) => {
        if (cacheKey) {
          answers.set(`${cacheKey}:${key}`, { items: loaded, at: Date.now() });
        }

        if (!isCancelled) {
          setItems(loaded);
        }
      })
      .finally(() => {
        if (!isCancelled) {
          setIsLoading(false);
        }
      });

    return () => {
      isCancelled = true;
    };
  }, [key, cacheKey, version]);

  return { items, isLoading };
}
