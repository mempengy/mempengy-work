import type { Actor } from '@mempengy/shared/actor';
import type { ClaimData, Wait } from './data/types';

export type { Wait } from './data/types';

/** What the huddle does for those in line. Without it nobody is put in one. */
export interface LineKeeper {
  /** Whether this actor can be woken later. */
  canWait: (actor: Actor) => boolean;
  /** It reached the head of the line: it holds the part now, or `isGone` and there is no such part any more. */
  granted: (wait: Wait, isGone: boolean) => void;
}

/** What an agent is told to do when a part is taken, in the words of the tools it has. */
export interface ClaimAdvice {
  /** After it was put in line for the part. */
  inLine: string;
  /** When a part is held by someone else and there is no line to join. */
  busy: string;
}

export const DEFAULT_CLAIM_ADVICE: ClaimAdvice = {
  inLine: 'work on another part, or end your turn. Do not try again before that.',
  busy: 'Work on another part, or ask them.'
};

/** Those waiting for a part, first come first served. */
export class ClaimLine {
  keeper?: LineKeeper;

  constructor(
    private readonly claimData: ClaimData,
    /** Runs an operation in its turn, giving it those whose claims do not run out as of then. */
    private readonly inOrder: <Result>(work: (keptActors: () => Promise<Actor[]>) => Promise<Result>) => Promise<Result>,
    private readonly advice: () => ClaimAdvice
  ) {}

  /** Those this actor waits for. */
  holdersAhead(actor: Actor): Promise<Actor[]> {
    return this.inOrder(async (keptActors) => this.claimData.holdersAhead(actor, await keptActors()));
  }

  waitsOf(actor: Actor): Promise<Wait[]> {
    return this.inOrder(() => this.claimData.waitsOf(actor));
  }

  /** Puts the actor in line, and says what it was told about that; empty when it cannot wait. */
  async join(wait: Wait, holder: Actor): Promise<string> {
    if (!this.keeper?.canWait(wait.actor)) {
      return '';
    }

    const { artifactId, part, blockId, actor } = wait;
    const outcome = await this.inOrder(async (keptActors) => this.claimData.joinLine({ artifactId, part, blockId, actor }, holder, await keptActors()));
    if (outcome === 'wouldDeadlock') {
      return 'You hold something they are waiting for, so you are not put in line: finish your own part and release it with artifact_release first.';
    }

    return `You are in line for it and will get a message when it is yours: ${this.advice().inLine}`;
  }

  /** Takes the actor out of line: for one part, or for everything. Whether it was in line. */
  leave(artifactId: number | null, actor: Actor, part?: string): Promise<boolean> {
    return this.inOrder(() => this.claimData.leaveLine(actor, artifactId, part));
  }
}
