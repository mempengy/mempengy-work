import type { ArtifactStore } from '../../artifacts';
import type { ArtifactKind } from '../../../shared/ipc';
import type { Actor } from '../../../shared/actor';
import type { CommentStore } from '../../comments';
import type { ClaimStore } from '../../claims';
import { BLANK_DOC } from '../../../shared/blank-doc';
import { docLinkMarker } from '../../../shared/doc-link';
import { flowLinkMarker } from '../../../shared/flow';
import { a2uiLinkMarker } from '../../../shared/a2ui';
import { htmlLinkMarker } from '../../../shared/html';
import { threadOf, type ToolConfig } from './tool-helpers';
import { formatFindings, lintDoc } from '../office/doc-lint';
import { changesPart, describeHeld, doPartsOverlap } from './claim-rules';
import type { LostComment } from '../../comment-follow';

export interface ClaimAccess {
  store: ClaimStore;
  /** Whether agents work in this chat side by side, so a whole page may only be rewritten by the one that claimed it. */
  areRequired: (threadId: string) => boolean;
  /** The window hears of a claim change in this chat. */ changed: (threadId: string) => void;
}

export function linkMarkerFor(artifact: { id: number; title: string; kind: ArtifactKind }): string {
  if (artifact.kind === 'flow') {
    return flowLinkMarker(artifact.id, artifact.title);
  }

  if (artifact.kind === 'a2ui') {
    return a2uiLinkMarker(artifact.id, artifact.title);
  }

  return artifact.kind === 'html' ? htmlLinkMarker(artifact.id, artifact.title) : docLinkMarker(artifact.id, artifact.title);
}

/** Whose chat a call is, and who is making it. */
interface Identity {
  resourceThreadId: (threadId: string) => string;
  actorOf: (threadId: string) => Actor;
}

/** Said to the model whenever a change to a title line has renamed the document, so that it does not report the old name. */
export const renameNote = (before: string | undefined, after: string) =>
  before !== undefined && before !== after ? ` This also renamed the document from "${before}" to "${after}".` : '';

/** A create goes by name, so it cannot tell which of several with that name is meant. */
export function refuseAmbiguous(named: { id: number; title: string }[], edit: string) {
  if (named.length > 1) {
    throw new Error(
      `Several are called "${named[0].title}" (${named.map((each) => `#${each.id}`).join(', ')}), so nothing was changed. Change the one that is meant by its id with ${edit}; if the user did not say which, ask them. Or use another title for a separate one.`
    );
  }
}

/** What the artifact tools of a chat share: the stores, who is calling, and the rules every write keeps. */
export class ArtifactSession {
  constructor(
    readonly store: ArtifactStore,
    readonly comments: CommentStore,
    readonly claims: ClaimAccess | undefined,
    private readonly identity: Identity
  ) {}

  readonly titles = (taskId: string) => new Map(this.store.list(taskId).map((doc) => [doc.id, doc.title]));

  readonly taskOf = (cfg: ToolConfig | undefined) => threadOf(cfg, this.identity.resourceThreadId);

  /** The actor of a call is the chat that is working (not the one that owns the documents): a member's own thread writes as the member. */
  readonly actorFor = (cfg: ToolConfig) => this.identity.actorOf(threadOf(cfg));

  readonly claimName = (actor: Actor) => (this.claims ? this.claims.store.nameOf(actor) : 'a member');

  /**
   * While several agents work in the chat, a member that replaces a whole canvas or surface must hold its page claim first: two members
   * rewriting the same page would lose one another's work.
   */
  readonly pageRule = (cfg: ToolConfig, artifactId: number) => {
    if (!this.claims || !this.claims.areRequired(this.taskOf(cfg)) || !this.actorFor(cfg).startsWith('member:')) {
      return;
    }

    const actor = this.actorFor(cfg);
    if (!this.claims.store.holds(artifactId, 'page', actor)) {
      throw new Error('Claim this page first with artifact_claim part page.');
    }
  };

  /** For a write's `guard`: refuses a change to a part another agent holds. The user's own edits never pass through here. */
  readonly claimGuard = (cfg: ToolConfig, artifactId: number) => (before: string, after: string) => {
    const actor = this.actorFor(cfg);
    const held = this.claims?.store.list(artifactId).find((claim) => claim.actor !== actor && changesPart(claim.part, before, after));
    if (held) {
      throw new Error(
        `${describeHeld(held, this.claimName(held.actor))}, so nothing was changed. Work on another part, leave a comment with the artifact_comment_add tool, or try again once it is released.`
      );
    }
  };

  /** Refuses a claim that covers some of what another agent already holds, under another heading. */
  readonly assertNoOverlap = (cfg: ToolConfig, artifact: { id: number; markdown: string }, part: string) => {
    const actor = this.actorFor(cfg);
    const held = this.claims?.store.list(artifact.id).find((claim) => claim.actor !== actor && doPartsOverlap(part, claim.part, artifact.markdown));
    if (held) {
      throw new Error(`${describeHeld(held, this.claimName(held.actor))}, and it overlaps ${part}. Claim another part.`);
    }
  };

  /** Appended to a write's result, so broken syntax is fixed without anyone asking for a check. A failed check never fails the write. */
  readonly lintNote = async (taskId: string, artifact: { kind: ArtifactKind; markdown: string }) => {
    if (artifact.kind !== 'doc') {
      return '';
    }

    try {
      const findings = await lintDoc(artifact.markdown, this.store.list(taskId));
      const problems = findings.filter((finding) => finding.level !== 'note');

      return problems.length ? `\n\nProblems found in this document; fix them with artifact_edit:\n${formatFindings(problems)}` : '';
    } catch {
      return '';
    }
  };

  /** Collects the comments a write takes the words from, to say so in the write's result: the writer knows where they belong. */
  readonly lostComments = () => {
    const lost: LostComment[] = [];
    const describe = ({ id, quote }: LostComment) => `#${id} ("${quote.length > 80 ? `${quote.slice(0, 80)}…` : quote}")`;

    return {
      onLost: (found: LostComment[]) => void lost.push(...found),
      note: () =>
        lost.length
          ? `\n\nYour change removed the text of ${lost.length === 1 ? 'comment' : 'comments'} ${lost.map(describe).join(', ')}. For each one that still applies, reply with the artifact_comment_reply tool and give the new wording as quote. Otherwise say in a reply why it no longer applies.`
          : ''
    };
  };

  /** A create with a title in use would swap out what the user may be editing, so it has to be asked for. An empty or untouched placeholder one can be filled. */
  readonly guardReplace = (taskId: string, request: { title: string; kind: ArtifactKind; replace: boolean | undefined; edit: string }) => {
    const { title, kind, replace, edit } = request;
    const named = this.store.list(taskId).filter((doc) => doc.kind === kind && doc.title.toLowerCase() === title.trim().toLowerCase());
    refuseAmbiguous(named, edit);
    const same = named[0];
    const text = same ? this.store.get(taskId, same.id)?.markdown.trim() : '';
    const isPlaceholder = !!same && kind === 'doc' && text === BLANK_DOC.trim();
    if (!replace && same && text && !isPlaceholder) {
      throw new Error(
        `#${same.id} "${same.title}" already exists, so nothing was changed. Change it with ${edit}. Pass replace: true only if the user asked you to start it over, or use another title for a separate one.`
      );
    }

    // An empty one that is filled now takes its author from this call; a written one that is replaced keeps its own.
    return !!same && (!text || isPlaceholder);
  };

  /** How a create writes: by the chat that is working, for the author it names. */
  readonly creating = (cfg: ToolConfig, taskId: string, author: string | undefined, reauthor: boolean) => ({
    actor: this.actorFor(cfg),
    author: this.store.authorNamed(taskId, author),
    reauthor
  });

  private authorLabel(author: Actor, authorName?: string) {
    if (author === 'user') {
      return 'the user';
    }

    if (author === 'persona') {
      return this.store.people?.nameOf('persona') ?? 'you';
    }

    return this.store.people?.nameOf(author) ?? authorName ?? 'a member';
  }

  readonly byLine = (doc: { author?: Actor | null; authorName?: string }) => (doc.author ? `, by ${this.authorLabel(doc.author, doc.authorName)}` : '');
}
