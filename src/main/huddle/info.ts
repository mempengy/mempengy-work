import { memberActor } from '../../shared/actor';
import { PRESET_HATS, type Hat } from '../../shared/huddle/hats';
import type { HuddleInfo } from '../../shared/ipc';
import type { ArtifactStore } from '../artifacts';
import type { ClaimStore } from '../claims';
import type { HuddleStore } from './store';

export interface InfoDeps {
  huddles: Pick<HuddleStore, 'get' | 'members'>;
  artifacts: Pick<ArtifactStore, 'list'>;
  claims?: Pick<ClaimStore, 'list'>;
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

  return deps.artifacts
    .list(threadId)
    .flatMap((member) =>
      deps.claims!.list(member.id).map((claim) => ({ artifactId: claim.artifactId, part: claim.part, actor: claim.actor, expiresAt: claim.expiresAt }))
    );
}

/** The huddle as the window shows it, or null once it has ended. */
export function huddleInfo(deps: InfoDeps, huddleId: string): HuddleInfo | null {
  const huddle = deps.huddles.get(huddleId);
  if (!huddle || huddle.status === 'ended') {
    return null;
  }

  const members = deps.huddles.members(huddleId);
  const claims = claimsOf(deps, huddle.threadId);

  return {
    id: huddle.id,
    status: huddle.status,
    goal: huddle.goal,
    budgetTokens: huddle.budgetTokens,
    usedTokens: deps.usage([huddle.threadId, ...members.map((member) => member.threadId)], huddle.startedAt),
    budgetReached: deps.budgetReached(huddle.id),
    claims,
    members: members.map((member) => {
      const hat = deps.hatOf?.(member.hatId, huddle.threadId) ?? PRESET_HATS.find((preset) => preset.id === member.hatId);
      const held = claims.find((heldClaim) => heldClaim.actor === memberActor(member.threadId));
      const doing = held ? `editing "${held.part.replace(/^(heading|slide|range|node):/, '')}"` : deps.doing(member.threadId);

      return {
        threadId: member.threadId,
        hatId: member.hatId,
        name: member.name,
        initials: hat?.initials ?? member.name.slice(0, 2),
        color: hat?.color ?? 2,
        avatar: hat?.avatar,
        status: member.status,
        note: member.note,
        doing
      };
    })
  };
}
