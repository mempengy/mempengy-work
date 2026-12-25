import { useEffect, useRef, useState } from 'preact/hooks';

/**
 * Runs a loader whenever its inputs change, drops the answer of a run that was replaced, and reports whether one is in flight.
 * The inputs must be plain values: they are compared by their JSON, so a new array with the same contents does not run it again.
 */
export function useAsyncList<Item>(load: (() => Promise<Item[]>) | null, inputs: readonly unknown[]): { items: Item[]; isLoading: boolean } {
  const [items, setItems] = useState<Item[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const loadRef = useRef(load);
  loadRef.current = load;
  const key = JSON.stringify(inputs);

  useEffect(() => {
    const loader = loadRef.current;
    if (!loader) {
      setItems([]);

      return;
    }

    let isCancelled = false;
    setIsLoading(true);
    void loader()
      .then((loaded) => {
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
  }, [key]);

  return { items, isLoading };
}
