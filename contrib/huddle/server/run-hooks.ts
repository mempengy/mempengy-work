import { CONSULT_TOOLS, MEMBER_RULES, MEMBER_RULES_OPEN, MEMBER_TOOLS, PRESET_HATS, type Hat } from '../common/hats';
import type { Block } from '../../../src/shared/transcript';
import type { PermissionMode, RunRole } from '../../../src/shared/events';
import type { RunHooks } from '../../../src/main/run-hooks';
import type { ThreadStore } from '../../../src/main/db';
import { copy } from '../../../src/themes/active';
import type { HuddleAddressing } from './addressing';
import { isHuddleLine } from '../common/lines';
import { expertRoster, HUDDLE_MODE_NOTE, standingIntent } from './prompts';
import type { HuddleService } from './service';
import type { HuddleRow, HuddleStore, MemberRow } from './store';
import { huddleCopy } from '../copy';

/** A sentence for each expert the agent asked, added or removed, from the tool calls that worked. Empty when it did none of that. */
export function whatWasDone(blocks: Block[]): string[] {
  const lines = blocks.flatMap((block) => {
    if (block.kind !== 'tool' || block.state !== 'done') {
      return [];
    }

    if (block.name === 'huddle_tell') {
      return [copy.editor.comments.didAsk(String(block.args.member))];
    }

    // These two answer in words for the user already: who joined, or who left.
    return (block.name === 'huddle_add' || block.name === 'huddle_remove') && block.output && !block.output.startsWith('Error') ? [block.output] : [];
  });

  return lines;
}

export interface HuddleRunHooksDeps {
  huddles: Pick<HuddleStore, 'member' | 'members' | 'get'>;
  threads: Pick<ThreadStore, 'get' | 'hasMode'>;
  /** Finds an expert by id: a preset, or one the user made. */
  hatOf: (id: string, chatId?: string) => Hat | undefined;
  /** Every expert a chat can use: the presets, the user's own, and those hatched in it. */
  hatsOf: (chatId: string) => Hat[];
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

/** The other experts, as a member's instructions list them. Read at each run, so it follows who joins and leaves. */
function rosterFor(deps: HuddleRunHooksDeps, member: MemberRow, huddle: HuddleRow): string {
  const isOver = huddle.status === 'ended';
  const members = isOver ? [member] : deps.huddles.members(huddle.id);
  const known = deps.hatsOf(huddle.threadId);
  const isMember = (hat: Hat) => members.some((other) => other.hatId === hat.id || other.name.toLowerCase() === hat.name.toLowerCase());
  const teammates = members
    .filter((other) => other.threadId !== member.threadId)
    .map((other) => ({ name: other.name, short: known.find((hat) => hat.id === other.hatId)?.short ?? '' }));

  return expertRoster({ teammates, others: known.filter((hat) => !isMember(hat)), isOver });
}

/** What the work is for, as the user approved it and has decided since. */
function intentFor(deps: HuddleRunHooksDeps, huddle: HuddleRow): string {
  const service = deps.service();
  // An expert that was only ever asked questions sits in a huddle that never had a goal, only a name.
  if (!service || huddle.goal === huddleCopy.errors.expertQuestions) {
    return '';
  }

  return standingIntent(huddle.goal, service.decisions(huddle.id), service.openQuestions(huddle.id));
}

/** What a member is told and may use: the rules every member gets, then its hat, then who else there is. */
function memberRole(
  hat: Hat,
  { rules, personaName, isReadOnly, roster, intent }: { rules: string; personaName: string; isReadOnly: boolean; roster: string; intent: string }
): RunRole {
  return {
    id: hat.id,
    prompt: [rules.replace('{persona}', personaName), hat.prompt, roster, intent].filter(Boolean).join('\n\n'),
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
          isReadOnly: huddle.status === 'ended',
          roster: rosterFor(deps, member, huddle),
          // The first message holds the goal too, but a long run is summarized, and an answer can come at any time.
          intent: intentFor(deps, huddle)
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
      if (deps.threads.hasMode(threadId, 'huddle')) {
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
    onComment: (threadId, commentId, text, pinned) => deps.addressing()?.onComment(threadId, commentId, text, pinned),
    isInternalLine: isHuddleLine,
    describeWork: whatWasDone
  };
}
