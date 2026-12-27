const HISTORY_LIMIT = 100;

/** Undo and redo over whole states. The caller says what the current state is, since it changes between steps. */
export class History<State> {
  private past: State[] = [];
  private future: State[] = [];

  get counts() {
    return { undo: this.past.length, redo: this.future.length };
  }

  /** Remembers the state right before a change. What was undone can no longer be redone. */
  push(current: State) {
    this.past = [...this.past, current].slice(-HISTORY_LIMIT);
    this.future = [];
  }

  reset() {
    this.past = [];
    this.future = [];
  }

  /** The state to go back to, or undefined when there is none. */
  undo(current: State): State | undefined {
    const target = this.past.pop();
    if (target !== undefined) {
      this.future.push(current);
    }

    return target;
  }

  redo(current: State): State | undefined {
    const target = this.future.pop();
    if (target !== undefined) {
      this.past.push(current);
    }

    return target;
  }
}
