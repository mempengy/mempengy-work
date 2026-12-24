import type { ClaimRow, ClaimStore } from '../../claims';
import { CLAIM_TTL_MS } from '../../claims';
import type { Actor } from '../../../shared/actor';
import type { Artifact } from '../../../shared/ipc';
import { threadOf, type ToolConfig } from './tool-helpers';
import { changedParts, changesPart, doPartsOverlap } from './claim-rules';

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
    private readonly identity: Identity
  ) {}

  private readonly taskOf = (cfg: ToolConfig) => threadOf(cfg, this.identity.resourceThreadId);
  private readonly actorFor = (cfg: ToolConfig) => this.identity.actorOf(threadOf(cfg));

  private heldByOthers(cfg: ToolConfig, artifactId: number): ClaimRow[] {
    const actor = this.actorFor(cfg);

    return this.claims?.store.list(artifactId).filter((claim) => claim.actor !== actor) ?? [];
  }

  /** Whether this call is a member's, while members work side by side. */
  private isMemberAmongOthers(cfg: ToolConfig): boolean {
    return !!this.claims?.areRequired(this.taskOf(cfg)) && this.actorFor(cfg).startsWith('member:');
  }

  /** Whether a change has to be compared with what is claimed, or claimed once made. */
  isTracking(cfg: ToolConfig, artifactId: number): boolean {
    return this.isMemberAmongOthers(cfg) || this.heldByOthers(cfg, artifactId).length > 0;
  }

  /** The caller is working on the artifact, so what it holds there gets its full time again. */
  renew(cfg: ToolConfig, artifactId: number) {
    this.claims?.store.renew(this.actorFor(cfg), artifactId);
  }

  /** Throws when the change would touch a part another agent holds. */
  assertFree(cfg: ToolConfig, artifactId: number, isTouched: (part: string) => boolean) {
    this.renew(cfg, artifactId);
    const held = this.heldByOthers(cfg, artifactId).find((claim) => isTouched(claim.part));
    if (held) {
      const { store } = this.claims!;
      throw new Error(
        `${held.part} of #${artifactId} is being edited by ${store.nameOf(held.actor)} ${store.describeEnd(held)}, so nothing was changed. Work on another part, leave a comment with the artifact_comment_add tool, or try again once it is released.`
      );
    }
  }

  /** For a write's `guard`. The user's own edits never pass through here. */
  readonly forWrite = (cfg: ToolConfig, artifactId: number) => (before: string, after: string) =>
    this.assertFree(cfg, artifactId, (part) => changesPart(part, before, after));

  /** While members work side by side, a member holds what it has just written, unless that would cover what another holds. */
  take(cfg: ToolConfig, artifact: { id: number; markdown: string }, parts: string[]) {
    if (!this.isMemberAmongOthers(cfg) || !parts.length) {
      return;
    }

    const others = this.heldByOthers(cfg, artifact.id);
    for (const part of parts) {
      if (!others.some((claim) => doPartsOverlap(part, claim.part, artifact.markdown))) {
        this.claims!.store.claim(artifact.id, part, this.actorFor(cfg), CLAIM_TTL_MS);
      }
    }

    this.claims!.changed(this.taskOf(cfg));
  }

  /** `take` for a rewrite of an artifact's text. */
  takeChanged(cfg: ToolConfig, before: string, after: Pick<Artifact, 'id' | 'kind' | 'markdown'>) {
    this.take(cfg, after, changedParts(after.kind, before, after.markdown));
  }
}
