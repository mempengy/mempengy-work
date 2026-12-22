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
function claimsOf(d: InfoDeps, threadId: string): HuddleInfo['claims'] {
  if (!d.claims) {
    return [];
  }

  return d.artifacts
    .list(threadId)
    .flatMap((a) => d.claims!.list(a.id).map((c) => ({ artifactId: c.artifactId, part: c.part, actor: c.actor, expiresAt: c.expiresAt })));
}

/** The huddle as the window shows it, or null once it has ended. */
export function huddleInfo(d: InfoDeps, huddleId: string): HuddleInfo | null {
  const h = d.huddles.get(huddleId);
  if (!h || h.status === 'ended') {
    return null;
  }

  const members = d.huddles.members(huddleId);
  const claims = claimsOf(d, h.threadId);

  return {
    id: h.id,
    status: h.status,
    goal: h.goal,
    budgetTokens: h.budgetTokens,
    usedTokens: d.usage([h.threadId, ...members.map((m) => m.threadId)], h.startedAt),
    budgetReached: d.budgetReached(h.id),
    claims,
    members: members.map((m) => {
      const hat = d.hatOf?.(m.hatId, h.threadId) ?? PRESET_HATS.find((x) => x.id === m.hatId);
      const held = claims.find((c) => c.actor === memberActor(m.threadId));
      const doing = held ? `editing "${held.part.replace(/^(heading|slide|range|node):/, '')}"` : d.doing(m.threadId);

      return {
        threadId: m.threadId,
        hatId: m.hatId,
        name: m.name,
        initials: hat?.initials ?? m.name.slice(0, 2),
        color: hat?.color ?? 2,
        avatar: hat?.avatar,
        status: m.status,
        note: m.note,
        doing
      };
    })
  };
}
