import { changesPart, isLockChanged, labelOf } from './agent/tools/claim-rules';
import { ClaimLine, DEFAULT_CLAIM_ADVICE, type ClaimAdvice } from './claim-line';
import type { ClaimData, ClaimRow, Grant, Wait } from './data/types';
import { NO_BLOCK, type Identified } from '@mempengy/shared/block-ids';
import type { ArtifactLocks } from './artifact-rows';
import type { Actor } from '@mempengy/shared/actor';

export type { ClaimRow } from './data/types';
export { CLAIM_TTL_MS, RESERVE_TTL_MS } from './data/claim-terms';

/** The clock of the claims. Tests pass their own. */
export type Clock = () => number;

/** How far ahead of its end a claim's holder is asked about, so that one does not run out between the asking and the operation. */
const LAPSE_MARGIN_MS = 5000;

/** The part and actor of a lock the user took away, as it is remembered until the holder is told. */
const takenKey = (actor: Actor, artifactId: number, part: string) => `${actor} ${artifactId} ${part}`;

/**
 * Claims say "I am working on this part of that artifact". The agent tools refuse a change to a part another agent holds (the user's
 * own edits are never refused). A claim expires unless it is renewed, or its holder waits for an answer. Claiming a part another
 * member holds is refused, with the name and the time it is held until.
 */
export class ClaimStore {
  readonly line: ClaimLine;
  /** Those the user took a lock from, to be told on their next write. */
  private readonly taken = new Set<string>();
  /** What an agent is told to do when a part is taken, in the words of the tools it has. */
  advice: ClaimAdvice = DEFAULT_CLAIM_ADVICE;
  /** The end of the last operation asked of the data. */
  private last: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly claimData: ClaimData,
    readonly nameOf: (actor: Actor) => string,
    private now: Clock = Date.now,
    /** Whether the actor waits for an answer: what it holds then does not expire. */
    private readonly isWaiting?: (actor: Actor) => boolean
  ) {
    this.line = new ClaimLine(
      claimData,
      (work) => this.inOrder(work),
      () => this.advice
    );
  }

  /**
   * Operations take effect in the order they were asked for, each with the kept actors of its own time: a huddle that ends leaves
   * every line and then drops its claims without waiting in between, and the second must not overtake the first.
   */
  private inOrder<Result>(work: (keptActors: () => Promise<Actor[]>) => Promise<Result>): Promise<Result> {
    const next = () => work(() => this.keptActors());
    const result = this.last.then(next, next);
    this.last = result.catch(() => undefined);

    return result;
  }

  /** Whose claims do not run out, as of now. Only the run knows who waits, so it is told to the data with each operation. */
  private async keptActors(): Promise<Actor[]> {
    const isWaiting = this.isWaiting;

    return isWaiting ? (await this.claimData.lapsingHolders(LAPSE_MARGIN_MS)).filter(isWaiting) : [];
  }

  /** Tells those who reached the head of a line. */
  private tellGranted(grants: Grant[]): void {
    for (const { wait, isGone } of grants) {
      if (!isGone) {
        this.taken.delete(takenKey(wait.actor, wait.artifactId, wait.part));
      }

      this.line.keeper?.granted(wait, isGone);
    }
  }

  private isLive({ actor, expiresAt }: ClaimRow): boolean {
    return expiresAt > this.now() || !!this.isWaiting?.(actor);
  }

  /** "until 14:05", or why a claim past that time still holds. */
  describeEnd({ expiresAt }: { expiresAt: number }): string {
    return expiresAt > this.now() ? `until ${new Date(expiresAt).toTimeString().slice(0, 5)}` : 'until they have their answer';
  }

  /** Gives the actor's claims their full time again: on one artifact, or all of them. */
  async renew(actor: Actor, artifactId?: number): Promise<void> {
    await this.inOrder(() => this.claimData.renew(actor, artifactId));
  }

  /** What an agent is told when a part it would change is another's. */
  private async refusal(wait: Wait, held: ClaimRow, label: string): Promise<string> {
    const advice =
      (await this.line.join(wait, held.actor)) || 'Work on another part, leave a comment with the artifact_comment_add tool, or try again once it is released.';

    return `${label} of #${wait.artifactId} is being edited by ${this.nameOf(held.actor)} ${this.describeEnd(held)}, so nothing was changed. ${advice}`;
  }

  /** The user takes a lock away. Its holder is told when it next writes there; the line moves on. */
  async take(artifactId: number, part: string, actor: Actor, blockId?: string): Promise<void> {
    this.taken.add(takenKey(actor, artifactId, part));
    await this.release(artifactId, part, actor, blockId);
  }

  private tellTaken(artifactId: number, actor: Actor) {
    const prefix = takenKey(actor, artifactId, '');
    const notices = [...this.taken].filter((notice) => notice.startsWith(prefix));
    if (notices.length) {
      for (const notice of notices) {
        this.taken.delete(notice);
      }

      const parts = notices.map((notice) => notice.slice(prefix.length)).join(', ');
      throw new Error(`The user released your lock on ${parts} of #${artifactId}, so nothing was changed. Read it again before you write.`);
    }
  }

  /** Throws when another actor holds a part that `isTouched`. The caller's own claims get their full time again. */
  async assertUntouched(artifactId: number, actor: Actor, isTouched: (claim: ClaimRow) => boolean, blocks: Identified[] = []): Promise<void> {
    this.tellTaken(artifactId, actor);
    const claims = await this.inOrder(() => this.claimData.renew(actor, artifactId));
    const held = claims.find((claim) => claim.actor !== actor && this.isLive(claim) && isTouched(claim));
    if (held) {
      throw new Error(await this.refusal({ artifactId, part: held.part, blockId: held.blockId, actor }, held, labelOf(held, blocks)));
    }
  }

  /** Throws when a rewrite of an artifact's text would change what another actor holds. A rename also takes the whole page. */
  async assertFree({ artifactId, actor, before, after, blocks, isRename }: Parameters<ArtifactLocks['assertFree']>[0]): Promise<void> {
    const isTouched = (claim: ClaimRow) =>
      (isRename && claim.part === 'page') ||
      (claim.blockId !== NO_BLOCK ? isLockChanged(claim.blockId, blocks.before, blocks.after) : changesPart(claim.part, before, after));
    await this.assertUntouched(artifactId, actor, isTouched, blocks.before);
  }

  /** Keeps a document's locks with their blocks. Whether what any claim is called changed. */
  async follow(artifactId: number): Promise<boolean> {
    return this.inOrder(async (keptActors) => {
      const { isChanged, grants } = await this.claimData.follow(artifactId, await keptActors());
      this.tellGranted(grants);

      return isChanged;
    });
  }

  /** Takes the part for this actor, or renews it. */
  async claim(artifactId: number, wanted: string | { part: string; blockId: string }, actor: Actor, ttlMs: number): Promise<ClaimRow> {
    const { part, blockId } = typeof wanted === 'string' ? { part: wanted, blockId: NO_BLOCK } : wanted;
    const outcome = await this.inOrder(async (keptActors) => this.claimData.claim({ artifactId, part, blockId, actor, ttlMs }, await keptActors()));
    if (!outcome.isTaken) {
      const { actor: holder, expiresAt } = outcome.heldBy;
      const advice = (await this.line.join({ artifactId, part, blockId, actor }, holder)) || this.advice.busy;
      throw new Error(`${part} of #${artifactId} is being edited by ${this.nameOf(holder)} ${this.describeEnd({ expiresAt })}. ${advice}`);
    }

    this.taken.delete(takenKey(actor, artifactId, part));

    return outcome.claim;
  }

  /** Gives the part up: one block of that name when `blockId` is given. Other claims are left as they are. */
  async release(artifactId: number, part: string, actor: Actor, blockId?: string): Promise<void> {
    await this.inOrder(async (keptActors) =>
      this.tellGranted(await this.claimData.release({ artifactId, part, actor, ...(blockId === undefined ? {} : { blockId }) }, await keptActors()))
    );
  }

  /** Gives up every claim the actor holds, when its run ends or its huddle does. */
  async releaseAll(actor: Actor): Promise<void> {
    await this.inOrder(async (keptActors) => this.tellGranted(await this.claimData.releaseAll(actor, await keptActors())));
  }

  /** Gives up what the actor holds on these artifacts. */
  async releaseIn(artifactIds: number[], actor: Actor): Promise<void> {
    await this.inOrder(async (keptActors) => this.tellGranted(await this.claimData.releaseIn(artifactIds, actor, await keptActors())));
  }

  /** The claims on an artifact that have not expired. */
  async list(artifactId: number): Promise<ClaimRow[]> {
    return (await this.inOrder(() => this.claimData.list(artifactId))).filter((claim) => this.isLive(claim));
  }

  /** Whether the actor holds the part right now. */
  async holds(artifactId: number, part: string, actor: Actor): Promise<boolean> {
    return (await this.list(artifactId)).some((claim) => claim.part === part && claim.actor === actor);
  }
}

/** The claims as the artifact store enforces them: every agent write is checked, and every write moves them with the text. */
export const locksOf = (claims: ClaimStore, moved: (threadId: string) => void): ArtifactLocks => ({
  assertFree: (change) => claims.assertFree(change),
  follow: async (threadId, artifactId) => {
    if (await claims.follow(artifactId)) {
      moved(threadId);
    }
  }
});
