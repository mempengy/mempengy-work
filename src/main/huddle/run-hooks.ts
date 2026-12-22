import { PRESET_HATS, type Hat } from '../../shared/huddle/hats';
import type { PermissionMode } from '../../shared/events';
import type { RunHooks } from '../run-hooks';
import type { ThreadStore } from '../db';
import type { HuddleAddressing } from './addressing';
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
  addressing: () => HuddleAddressing | undefined;
}

/** How the huddle takes part in runs: its members' hats and rules, the messages waiting for a chat, and what the members are doing. */
export function huddleRunHooks(deps: HuddleRunHooksDeps): RunHooks {
  return {
    options(threadId) {
      const member = deps.huddles.member(threadId);
      const huddle = member && member.status !== 'removed' ? deps.huddles.get(member.huddleId) : undefined;
      if (!member || !huddle) {
        return undefined;
      }

      const preset = deps.hatOf(member.hatId, huddle.threadId) ?? PRESET_HATS.find((preset) => preset.id === member.hatId);
      if (!preset) {
        return undefined;
      }

      return {
        sharesFolder: true,
        hat: { id: preset.id, name: preset.name, prompt: preset.prompt },
        model: preset.model || undefined,
        // Under the permission of the chat the huddle works in.
        permission: deps.threads.get(huddle.threadId)?.permission ?? deps.defaultPermission(),
        // Only the blind round changes a member's run: without it the member may read the floor as it is.
        openRules: deps.service()?.blindRound() === false,
        // A member of a closed huddle only answers a follow-up: it reads, and changes nothing.
        readOnly: huddle.status === 'ended'
      };
    },
    inbox: (threadId) => deps.service()?.inboxFor(threadId) ?? [],
    onEvent: (threadId, ev) => deps.service()?.onEvent(threadId, ev),
    onTurnEnd: (threadId) => deps.service()?.onTurnEnd(threadId),
    takeMessage: (threadId, message) => deps.addressing()?.takeMessage(threadId, message) ?? false,
    beforeMessage: (threadId, message) => deps.addressing()?.beforeMessage(threadId, message),
    onComment: (threadId, commentId, text) => deps.addressing()?.onComment(threadId, commentId, text)
  };
}
