import { signal } from '@preact/signals-react';
import { usePaneId } from '@/pane-context';

/** The rows the user opened. Kept outside the components: a row is drawn anew when the fold around it opens again. */
const openRows = signal<ReadonlySet<string>>(new Set());

export function useRememberedOpen(rowKey: string) {
  // Per split pane: opening a row in one pane leaves the same chat in another as it was.
  const key = `${usePaneId() ?? ''} ${rowKey}`;
  const toggle = () => {
    const next = new Set(openRows.value);
    if (!next.delete(key)) {
      next.add(key);
    }

    openRows.value = next;
  };

  return [openRows.value.has(key), toggle] as const;
}
