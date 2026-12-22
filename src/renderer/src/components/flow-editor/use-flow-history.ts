import { useState } from 'preact/hooks';
import { History } from './history';
import type { Snapshot } from './model';

/** Undo and redo of the canvas. */
export function useFlowHistory(snapshot: () => Snapshot) {
  const [counts, setCounts] = useState({ undo: 0, redo: 0 });
  const [history] = useState(() => new History<Snapshot>());
  const sync = () => setCounts(history.counts);

  /** Call right before any user mutation so it can be undone. */
  const push = () => {
    history.push(snapshot());
    sync();
  };

  const reset = () => {
    history.reset();
    sync();
  };

  const goTo = (target: Snapshot | undefined, restore: (snapshot: Snapshot) => void) => {
    if (target) {
      restore(target);
      sync();
    }
  };

  const undo = (restore: (snapshot: Snapshot) => void) => goTo(history.undo(snapshot()), restore);
  const redo = (restore: (snapshot: Snapshot) => void) => goTo(history.redo(snapshot()), restore);

  return { counts, push, reset, undo, redo };
}
