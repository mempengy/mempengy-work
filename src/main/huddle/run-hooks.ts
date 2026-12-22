import { PRESET_HATS, type Hat } from '../../shared/huddle/hats';
import type { PermissionMode } from '../../shared/events';
import type { RunHooks } from '../run-hooks';
import type { ThreadStore } from '../db';
import type { HuddleService } from './service';
import type { HuddleStore } from './store';

export interface HuddleRunHooksDeps {
  huddles: Pick<HuddleStore, 'member' | 'get'>;
  threads: Pick<ThreadStore, 'get'>;
  /** Finds an expert by id: a preset, or one the user made. */
  hatOf: (id: string, chatId?: string) => Hat | undefined;
  /** The permission a chat falls back to. */
  defaultPermission: () => PermissionMode;
  /** The service is made once the run coordinator exists (it starts runs), so it is reached through this. */
  service: () => HuddleService | undefined;
}

/** How the huddle takes part in runs: its members' hats and rules, the messages waiting for a chat, and what the members are doing. */
export function huddleRunHooks(d: HuddleRunHooksDeps): RunHooks {
  return {
    options(threadId) {
      const member = d.huddles.member(threadId);
      const huddle = member && member.status !== 'removed' ? d.huddles.get(member.huddleId) : undefined;
      if (!member || !huddle) {
        return undefined;
      }

      const preset = d.hatOf(member.hatId, huddle.threadId) ?? PRESET_HATS.find((h) => h.id === member.hatId);
      if (!preset) {
        return undefined;
      }

      return {
        sharesFolder: true,
        hat: { id: preset.id, name: preset.name, prompt: preset.prompt },
        model: preset.model || undefined,
        // Under the permission of the chat the huddle works in.
        permission: d.threads.get(huddle.threadId)?.permission ?? d.defaultPermission(),
        // Only the blind round changes a member's run: without it the member may read the floor as it is.
        openRules: d.service()?.blindRound() === false,
        // A member of a closed huddle only answers a follow-up: it reads, and changes nothing.
        readOnly: huddle.status === 'ended'
      };
    },
    inbox: (threadId) => d.service()?.inboxFor(threadId) ?? [],
    onEvent: (threadId, ev) => d.service()?.onEvent(threadId, ev),
    onTurnEnd: (threadId) => d.service()?.onTurnEnd(threadId)
  };
}
