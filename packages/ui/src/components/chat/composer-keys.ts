import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

interface ListKeys {
  count: number;
  setPick: (update: (current: number) => number) => void;
  onAccept: () => void;
  onDismiss: () => void;
}

/** The keys that move through, take from and close a list above the composer. Says whether the key was one of them. */
export function handleListKey(e: ReactKeyboardEvent, { count, setPick, onAccept, onDismiss }: ListKeys): boolean {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    setPick((current) => (current + (e.key === 'ArrowDown' ? 1 : count - 1)) % count);

    return true;
  }

  if ((e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) || e.key === 'Tab') {
    e.preventDefault();
    onAccept();

    return true;
  }

  if (e.key === 'Escape') {
    e.preventDefault();
    onDismiss();

    return true;
  }

  return false;
}
