/**
 * Something a store tells the rest of the app when it changes. The stores say it where they change, so no caller has to
 * remember to follow a change with a rebuild.
 */
export class Changed {
  private listeners = new Set<() => void>();

  /** Returns a function that stops listening. */
  on(listener: () => void): () => void {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  }

  emit() {
    for (const listener of [...this.listeners]) {
      listener();
    }
  }
}
