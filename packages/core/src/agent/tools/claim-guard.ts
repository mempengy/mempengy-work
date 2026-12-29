import type { ClaimRow, ClaimStore } from '../../claims';
import { CLAIM_TTL_MS } from '../../claims';
import type { Actor } from '@mempengy/shared/actor';
import type { Artifact } from '@mempengy/shared/ipc';
import type { Identified } from '@mempengy/shared/block-ids';
import { threadOf, type ToolConfig } from './tool-helpers';
import { changedParts, doPartsOverlap, type Written } from './claim-rules';

export interface ClaimAccess {
  store: ClaimStore;
  /** Whether agents work in this chat side by side, so that a member holds what it writes. */
  areRequired: (threadId: string) => boolean;
  /** The window hears of a claim change in this chat. */ changed: (threadId: string) => void;
}

/** Whose chat a call is, and who is making it. */
export interface Identity {
  resourceThreadId: (threadId: string) => string;
  actorOf: (threadId: string) => Actor;
}

/** What every tool that changes an artifact asks before and after: is it free, and who holds it now. */
export class ClaimGuard {
  constructor(
    private readonly claims: ClaimAccess | undefined,
    private readonly identity: Identity,
    /** A document's blocks, for a claim on what was written in it. */
    private readonly blocksOf: (threadId: string, artifactId: number) => Promise<Identified[]>
  ) {}

  private readonly taskOf = (cfg: ToolConfig) => threadOf(cfg, this.identity.resourceThreadId);
  private readonly actorFor = (cfg: ToolConfig) => this.identity.actorOf(threadOf(cfg));

  private async heldByOthers(cfg: ToolConfig, artifactId: number): Promise<ClaimRow[]> {
    const actor = this.actorFor(cfg);

    return this.claims ? (await this.claims.store.list(artifactId)).filter((claim) => claim.actor !== actor) : [];
  }

  /** Whether this call is a member's, while members work side by side. */
  private isMemberAmongOthers(cfg: ToolConfig): boolean {
    return !!this.claims?.areRequired(this.taskOf(cfg)) && this.actorFor(cfg).startsWith('agent:');
  }

  /** Whether a change has to be compared with what is claimed, or claimed once made. */
  async isTracking(cfg: ToolConfig, artifactId: number): Promise<boolean> {
    return this.isMemberAmongOthers(cfg) || (await this.heldByOthers(cfg, artifactId)).length > 0;
  }

  /** The caller is working on the artifact, so what it holds there gets its full time again. */
  async renew(cfg: ToolConfig, artifactId: number): Promise<void> {
    await this.claims?.store.renew(this.actorFor(cfg), artifactId);
  }

  /** For a change the store cannot see into, such as a file's slide or cells: the tool says which parts it touches. */
  async assertFree(cfg: ToolConfig, artifactId: number, isTouched: (part: string) => boolean): Promise<void> {
    await this.claims?.store.assertUntouched(artifactId, this.actorFor(cfg), (claim) => isTouched(claim.part));
  }

  /** While members work side by side, a member holds what it has just written, unless that would cover what another holds. */
  async take(cfg: ToolConfig, artifactId: number, parts: Written[], blocks: Identified[] = []): Promise<void> {
    if (!this.isMemberAmongOthers(cfg) || !parts.length) {
      return;
    }

    const others = await this.heldByOthers(cfg, artifactId);
    const isFree = (part: Written) => !others.some((claim) => doPartsOverlap(part, claim, blocks));
    for (const part of parts.flatMap((wanted) => (isFree(wanted) ? [wanted] : (wanted.instead ?? []).filter(isFree)))) {
      await this.claims!.store.claim(artifactId, part, this.actorFor(cfg), CLAIM_TTL_MS);
    }

    this.claims!.changed(this.taskOf(cfg));
  }

  /** `take` for a rewrite of an artifact's text. */
  async takeChanged(config: ToolConfig, before: string, after: Pick<Artifact, 'id' | 'kind' | 'markdown'>): Promise<void> {
    // Only a document's parts are blocks.
    const blocks = after.kind === 'doc' && this.isMemberAmongOthers(config) ? await this.blocksOf(this.taskOf(config), after.id) : [];
    await this.take(config, after.id, changedParts(after.kind, before, after.markdown, blocks), blocks);
  }
}
