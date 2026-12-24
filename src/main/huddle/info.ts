import { memberActor, type Actor } from '../../shared/actor';
import { PRESET_HATS, UNLIMITED_BUDGET, type Hat } from '../../shared/huddle/hats';
import type { HuddleInfo } from '../../shared/ipc';
import type { ArtifactStore } from '../artifacts';
import type { ClaimStore } from '../claims';
import type { HuddleStore, MemberRow } from './store';

export interface InfoDeps {
  huddles: Pick<HuddleStore, 'get' | 'members' | 'questions'>;
  nameOf: (actor: Actor) => string;
  artifacts: Pick<ArtifactStore, 'list'> & Partial<Pick<ArtifactStore, 'get'>>;
  claims?: Pick<ClaimStore, 'list'> & Partial<Pick<ClaimStore, 'sectionNumber' | 'line'>>;
  /** Tokens spent by these chats since a time. */
  usage: (threadIds: string[], since: number) => number;
  hatOf?: (id: string, chatId?: string) => Hat | undefined;
  /** What a member is doing now, as its latest tool call says. */
  doing: (threadId: string) => string;
  budgetReached: (huddleId: string) => boolean;
}

/** The live claims on every artifact of a chat. */
function claimsOf(deps: InfoDeps, threadId: string): HuddleInfo['claims'] {
  if (!deps.claims) {
    return [];
  }

  return deps.artifacts.list(threadId).flatMap((artifact) => {
    const held = deps.claims!.list(artifact.id);
    const markdown = held.some((claim) => claim.blockId >= 0) ? (deps.artifacts.get?.(threadId, artifact.id)?.markdown ?? '') : '';

    return held.map((claim) => {
      const { artifactId, part, actor, expiresAt } = claim;
      const nth = deps.claims!.sectionNumber?.(claim, markdown);

      return { artifactId, part, actor, expiresAt, blockId: claim.blockId, ...(nth === undefined ? {} : { nth }) };
    });
  });
}

/** What a member is doing: the part it holds, its latest call, or, once its run is over, waiting for the user. */
function doingOf(deps: InfoDeps, member: MemberRow, heldPart: string | undefined, isWaitingForUser: boolean): string {
  const [holder] = deps.claims?.line?.holdersAhead(memberActor(member.threadId)) ?? [];
  if (holder && member.status !== 'running') {
    return `waiting for ${deps.nameOf(holder)}`;
  }

  if (heldPart && !isWaitingForUser) {
    return `editing "${heldPart.replace(/^(heading|block|slide|range|node):/, '')}"`;
  }

  return deps.doing(member.threadId) || (isWaitingForUser && member.status === 'idle' ? 'waiting for your answer' : '');
}

/** The huddle as the window shows it, or null once it has ended. */
export function huddleInfo(deps: InfoDeps, huddleId: string): HuddleInfo | null {
  const huddle = deps.huddles.get(huddleId);
  if (!huddle || huddle.status === 'ended') {
    return null;
  }

  const members = deps.huddles.members(huddleId);
  const claims = claimsOf(deps, huddle.threadId);
  const usedTokens = deps.usage([huddle.threadId, ...members.map((member) => member.threadId)], huddle.startedAt);
  const questions = deps.huddles.questions.open(huddleId);
  // The flag is gone after a restart, so a paused huddle that has nothing left of its budget counts too.
  const isSpent = huddle.status === 'paused' && huddle.budgetTokens !== UNLIMITED_BUDGET && usedTokens >= huddle.budgetTokens;

  return {
    id: huddle.id,
    status: huddle.status,
    goal: huddle.goal,
    budgetTokens: huddle.budgetTokens,
    usedTokens,
    budgetReached: deps.budgetReached(huddle.id) || isSpent,
    claims,
    questions: questions.map(({ id, askedBy, header, question, options, recommendation, why }) => ({
      id,
      askedBy,
      name: deps.nameOf(askedBy),
      header,
      question,
      options,
      recommendation,
      why
    })),
    members: members.map((member) => {
      const hat = deps.hatOf?.(member.hatId, huddle.threadId) ?? PRESET_HATS.find((preset) => preset.id === member.hatId);
      const held = claims.find((heldClaim) => heldClaim.actor === memberActor(member.threadId));
      const isWaitingForUser = questions.some((question) => question.askedBy === memberActor(member.threadId));

      return {
        threadId: member.threadId,
        hatId: member.hatId,
        name: member.name,
        initials: hat?.initials ?? member.name.slice(0, 2),
        color: hat?.color ?? 2,
        avatar: hat?.avatar,
        status: member.status,
        note: member.note,
        doing: doingOf(deps, member, held?.part, isWaitingForUser)
      };
    })
  };
}
