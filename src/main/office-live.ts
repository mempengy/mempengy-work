import type { OfficeLiveChange, OfficeLiveRequest, OfficeLiveSession } from '../shared/office';

/**
 * Talks to the Office editor that has a file open, so an agent's edit appears in it without reopening the file. Every call gives
 * null when no editor answers, and the caller falls back to storing the file and letting the pane reload it.
 */
export class OfficeLive {
  private last = 0;
  private waiting = new Map<number, (value: unknown) => void>();

  /** `send` returns false when there is no window to send to. */
  constructor(
    private send: (request: OfficeLiveRequest) => boolean,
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
      this.waiting.set(rid, done);
      if (!this.send({ ...request, rid } as OfficeLiveRequest)) {
        done(null);
      }
    });
  }
}

type DistributiveOmit<Union, Keys extends string> = Union extends unknown ? Omit<Union, Keys> : never;
