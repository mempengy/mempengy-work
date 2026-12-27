import { useMemo, useRef } from 'preact/hooks';

/**
 * Items grouped by their file. A file whose items did not change keeps the very same array, so the card for it is not redrawn
 * because something happened in another file.
 */
export function useGroupedByFile<Item extends { filePath: string }>(items: readonly Item[]): Map<string, Item[]> {
  const previous = useRef(new Map<string, Item[]>());

  return useMemo(() => {
    const grouped = new Map<string, Item[]>();
    for (const item of items) {
      const list = grouped.get(item.filePath);
      if (list) {
        list.push(item);
      } else {
        grouped.set(item.filePath, [item]);
      }
    }

    for (const [path, list] of grouped) {
      const before = previous.current.get(path);
      if (before && before.length === list.length && before.every((item, i) => item === list[i])) {
        grouped.set(path, before);
      }
    }

    previous.current = grouped;

    return grouped;
  }, [items]);
}
