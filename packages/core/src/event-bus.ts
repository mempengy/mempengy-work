import type { Actor } from '@mempengy/shared/actor';

/** What the app tells every feature that listens, by name. A feature never needs the code that says it. */
export interface AppEvents {
  /** A chat's turn ended for good, with the last thing it said. */
  turnEnded: { threadId: string; text: string; outcome: 'done' | 'failed' | 'stopped' };
  /** A document was written, by the user or by an agent. */
  documentChanged: { threadId: string; artifactId: number; version: number; actor: Actor };
}

type Listener<Name extends keyof AppEvents> = (event: AppEvents[Name]) => void;

/** The core says what happened; features listen. A listener that throws is skipped, so one feature cannot stop the others hearing it. */
export class EventBus {
  private listeners = new Map<keyof AppEvents, Set<Listener<keyof AppEvents>>>();
  /** Runs a listener as the owner of the chat the event is about. Set once the chats are known; until then listeners run as the emitter. */
  enterChat: <Result>(threadId: string, work: () => Result) => Result = (_threadId, work) => work();

  /** Returns a function that stops listening. */
  on<Name extends keyof AppEvents>(name: Name, listener: Listener<Name>): () => void {
    const set = this.listeners.get(name) ?? new Set();
    this.listeners.set(name, set);
    set.add(listener as Listener<keyof AppEvents>);

    return () => void set.delete(listener as Listener<keyof AppEvents>);
  }

  emit<Name extends keyof AppEvents>(name: Name, event: AppEvents[Name]) {
    for (const listener of [...(this.listeners.get(name) ?? [])]) {
      try {
        this.enterChat(event.threadId, () => listener(event));
      } catch (e) {
        console.error(`A listener of "${name}" failed:`, e);
      }
    }
  }
}
