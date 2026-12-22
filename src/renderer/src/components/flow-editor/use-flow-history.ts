import { useRef, useState } from 'preact/hooks';
import type { Snapshot } from './model';

const HISTORY_LIMIT = 100;

/** Undo and redo stacks of the canvas. */
export function useFlowHistory(snapshot: () => Snapshot) {
  const [counts, setCounts] = useState({ undo: 0, redo: 0 });
  const past = useRef<Snapshot[]>([]);
  const future = useRef<Snapshot[]>([]);
  const sync = () => setCounts({ undo: past.current.length, redo: future.current.length });

  /** Call right before any user mutation so it can be undone. */
  const push = () => {
    past.current.push(snapshot());
    if (past.current.length > HISTORY_LIMIT) {
      past.current.shift();
    }

    future.current = [];
    sync();
  };

  const reset = () => {
    past.current = [];
    future.current = [];
    sync();
  };

  const step = (from: Snapshot[], to: Snapshot[], restore: (snapshot: Snapshot) => void) => {
    const target = from.pop();
    if (!target) {
      return;
    }

    to.push(snapshot());
    restore(target);
    sync();
  };

  const undo = (restore: (snapshot: Snapshot) => void) => step(past.current, future.current, restore);
  const redo = (restore: (snapshot: Snapshot) => void) => step(future.current, past.current, restore);

  return { counts, push, reset, undo, redo };
}
