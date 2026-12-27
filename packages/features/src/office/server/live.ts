import type { OfficeLiveChange, OfficeLiveRequest, OfficeLiveSession } from '@mempengy/shared/features/office/common/live';

/**
 * Talks to the Office editor that has a file open, so an agent's edit appears in it without reopening the file. Every call gives
 * null when no editor answers, and the caller falls back to storing the file and letting the pane reload it.
 */
export class OfficeLive {
  private last = 0;
  private waiting = new Map<number, (value: unknown) => void>();

  /** `send` asks every window, since any of them may have the file open, and returns how many it asked. */
  constructor(
    private send: (request: OfficeLiveRequest) => number,
    private timeoutMs = 5000
  ) {}

  /** Has the editor save what the user typed. For PowerPoint it also gives the state an edit must be made on. */
  begin = (docId: number) => this.ask<OfficeLiveSession>({ op: 'begin', docId });

  /** Puts a change into the open editor. `version` is the one the change was stored as. */
  apply = async (docId: number, version: number, change: OfficeLiveChange) => (await this.ask<boolean>({ op: 'apply', docId, version, change })) === true;

  reply(rid: number, value: unknown) {
    this.waiting.get(rid)?.(value);
  }

  private ask<Answer>(request: DistributiveOmit<OfficeLiveRequest, 'rid'>): Promise<Answer | null> {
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
