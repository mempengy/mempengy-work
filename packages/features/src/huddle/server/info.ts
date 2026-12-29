import { type Actor, agentActor, NO_BLOCK } from '@mempengy/shared/feature-api/shared';
import { PRESET_HATS, UNLIMITED_BUDGET, type Hat } from '@mempengy/shared/features/huddle/common/hats';
import type { HuddleInfo } from '@mempengy/shared/features/huddle/common/types';
import type { ArtifactStore, ClaimStore } from '@mempengy/feature-api/main';
import type { HuddleStore, MemberRow } from './store';

export interface InfoDeps {
  huddles: Pick<HuddleStore, 'get' | 'members' | 'questions'>;
  nameOf: (actor: Actor) => string;
  artifacts: Pick<ArtifactStore, 'list'> & Partial<Pick<ArtifactStore, 'get'>>;
  claims?: Pick<ClaimStore, 'list'> & Partial<Pick<ClaimStore, 'line'>>;
  /** Tokens spent by these chats since a time. */
  usage: (threadIds: string[], since: number) => number;
  hatOf?: (id: string, chatId?: string) => Hat | undefined;
  /** What a member is doing now, as its latest tool call says. */
  doing: (threadId: string) => string;
  budgetReached: (huddleId: string) => boolean;
  /** The claims last read for each chat, and who is ahead of each actor in line: what is shown while they are read again. */
  claimsCache: Map<string, HuddleInfo['claims']>;
  holdersCache: Map<string, Actor[]>;
}

/** The live claims on every artifact of a chat. */
function claimsOf(deps: InfoDeps, threadId: string): HuddleInfo['claims'] {
  if (!deps.claims) {
    return [];
  }

  void (async () => {
    const artifacts = await deps.artifacts.list(threadId);
    const out: HuddleInfo['claims'] = [];
    for (const artifact of artifacts) {
      for (const { artifactId, part, actor, expiresAt, blockId } of await deps.claims!.list(artifact.id)) {
        out.push({ artifactId, part, actor, expiresAt, ...(blockId === NO_BLOCK ? {} : { blockId }) });
      }
    }

    deps.claimsCache.set(threadId, out);
  })();

  return deps.claimsCache.get(threadId) ?? [];
}

/** What a member is doing: the part it holds, its latest call, or, once its run is over, waiting for the user. */
function doingOf(deps: InfoDeps, member: MemberRow, heldPart: string | undefined, isWaitingForUser: boolean): string {
  const actor = agentActor(member.threadId);
  if (deps.claims?.line) {
    void deps.claims.line.holdersAhead(actor).then((list) => deps.holdersCache.set(actor, list));
  }

  const [holder] = deps.holdersCache.get(actor) ?? [];
  if (holder && member.status !== 'running') {
    return `Waiting for ${deps.nameOf(holder)}`;
  }

  if (heldPart && !isWaitingForUser) {
    return `Editing "${heldPart.replace(/^(heading|block|slide|range|node):/, '')}"`;
  }

  return deps.doing(member.threadId) || (isWaitingForUser && member.status === 'idle' ? 'Waiting for your answer' : '');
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
      const held = claims.find((heldClaim) => heldClaim.actor === agentActor(member.threadId));
      const isWaitingForUser = questions.some((question) => question.askedBy === agentActor(member.threadId));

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
