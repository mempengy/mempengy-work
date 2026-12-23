import { CONSULT_TOOLS, MEMBER_RULES, MEMBER_RULES_OPEN, MEMBER_TOOLS, PRESET_HATS, type Hat } from '../../shared/huddle/hats';
import type { PermissionMode, RunRole } from '../../shared/events';
import type { RunHooks } from '../run-hooks';
import type { ThreadStore } from '../db';
import type { HuddleAddressing } from './addressing';
import { HUDDLE_MODE_NOTE } from './prompts';
import type { HuddleService } from './service';
import type { HuddleStore } from './store';

export interface HuddleRunHooksDeps {
  huddles: Pick<HuddleStore, 'member' | 'get'>;
  threads: Pick<ThreadStore, 'get'>;
  /** Finds an expert by id: a preset, or one the user made. */
  hatOf: (id: string, chatId?: string) => Hat | undefined;
  /** The permission a chat falls back to. */
  defaultPermission: () => PermissionMode;
  personaName: () => string;
  /** The service is made once the run coordinator exists (it starts runs), so it is reached through this. */
  service: () => HuddleService | undefined;
  addressing: () => HuddleAddressing | undefined;
}

/** The tools a member writes its messages with. */
const MESSAGE_TOOLS: RunRole['streamedText'] = {
  huddle_post: { text: 'text' },
  huddle_ask: { text: 'question', to: 'member' },
  huddle_reply: { text: 'text' }
};

/** What a member is told and may use: the rules every member gets, then its hat. */
function memberRole(hat: Hat, { rules, personaName, isReadOnly }: { rules: string; personaName: string; isReadOnly: boolean }): RunRole {
  return {
    id: hat.id,
    prompt: `${rules.replace('{persona}', personaName)}\n\n${hat.prompt}`,
    tools: isReadOnly ? CONSULT_TOOLS : MEMBER_TOOLS,
    streamedText: MESSAGE_TOOLS
  };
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
        role: memberRole(preset, {
          // Only the blind round changes a member's rules: without it the member may read the floor as it is.
          rules: deps.service()?.blindRound() === false ? MEMBER_RULES_OPEN : MEMBER_RULES,
          personaName: deps.personaName(),
          // A member of a closed huddle only answers a follow-up: it reads, and changes nothing.
          isReadOnly: huddle.status === 'ended'
        }),
        model: preset.model || undefined,
        // Under the permission of the chat the huddle works in.
        permission: deps.threads.get(huddle.threadId)?.permission ?? deps.defaultPermission()
      };
    },
    // Huddle mode is on for the chat: the user wants experts on this request. Starting a huddle switches it off.
    // Also catch the facilitator up on any post-huddle expert exchanges since its last turn.
    notes: (threadId) => {
      const notes: string[] = [];
      if (deps.threads.get(threadId)?.huddle) {
        notes.push(HUDDLE_MODE_NOTE);
      }

      const catchUp = deps.service()?.facilitatorCatchUp(threadId);
      if (catchUp) {
        notes.push(catchUp);
      }

      return notes;
    },
    inbox: (threadId) => deps.service()?.inboxFor(threadId) ?? [],
    onEvent: (threadId, ev) => deps.service()?.onEvent(threadId, ev),
    onTurnEnd: (threadId, outcome) => deps.service()?.onTurnEnd(threadId, outcome),
    takeMessage: (threadId, message) => deps.addressing()?.takeMessage(threadId, message) ?? false,
    beforeMessage: (threadId, message) => deps.addressing()?.beforeMessage(threadId, message),
    onComment: (threadId, commentId, text) => deps.addressing()?.onComment(threadId, commentId, text),
    checkComment: (threadId, text) => deps.addressing()?.checkComment(threadId, text)
  };
}
