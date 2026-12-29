import type { OfficeLiveChange, OfficeLiveRequest, OfficeLiveSession } from '@mempengy/shared/features/office/common/live';

/** The answer of nobody: the feature is closing. */
const GIVE_UP = Symbol('give up');

/**
 * Talks to the Office editor that has a file open, so an agent's edit appears in it without reopening the file. Every call gives
 * null when no editor answers, and the caller falls back to storing the file and letting the pane reload it.
 */
export class OfficeLive {
  private last = 0;
  private waiting = new Map<number, (value: unknown) => void>();
  private isDisposed = false;

  /** `send` asks every window, since any of them may have the file open, and returns how many it asked. */
  constructor(
    private send: (request: OfficeLiveRequest) => number,
    private timeoutMs = 5000
  ) {}

  /** Has the editor save what the user typed. For PowerPoint it also gives the state an edit must be made on. */
  begin = (docId: number) => this.ask<OfficeLiveSession>({ op: 'begin', docId });

  /** Puts a change into the open editor. `version` is the one the change was stored as. */
  apply = async (docId: number, version: number, change: OfficeLiveChange) => (await this.ask<boolean>({ op: 'apply', docId, version, change })) === true;

  /** Whether an editor is being asked for something, so an edit is under way. */
  isBusy(): boolean {
    return this.waiting.size > 0;
  }

  /** Gives up on every editor: what waits for one gets no answer, and nothing is asked from now on. */
  dispose(): void {
    this.isDisposed = true;
    for (const answer of this.waiting.values()) {
      answer(GIVE_UP);
    }
  }

  reply(rid: number, value: unknown) {
    this.waiting.get(rid)?.(value);
  }

  private ask<Answer>(request: DistributiveOmit<OfficeLiveRequest, 'rid'>): Promise<Answer | null> {
    if (this.isDisposed) {
      return Promise.resolve(null);
    }

    const rid = ++this.last;

    return new Promise((resolve) => {
      const done = (value: unknown) => {
        clearTimeout(timer);
        this.waiting.delete(rid);
        resolve((value as Answer) ?? null);
      };

      const timer = setTimeout(done, this.timeoutMs, null);
      let answers = 0;
      let asked = Number.POSITIVE_INFINITY;
      // The first window with an editor on the file answers for all; without one, it takes every window to say so.
      const settle = () => answers >= asked && done(null);
      this.waiting.set(rid, (value) => {
        if (value === GIVE_UP) {
          return done(null);
        }

        if (value !== null && value !== undefined) {
          return done(value);
        }

        answers++;
        settle();
      });
      asked = this.send({ ...request, rid } as OfficeLiveRequest);
      settle();
    });
  }
}

type DistributiveOmit<Union, Keys extends string> = Union extends unknown ? Omit<Union, Keys> : never;
