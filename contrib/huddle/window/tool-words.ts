import type { ChatSlots } from '../../../src/renderer/src/chat-slots';
import type { ToolWords } from '../../../src/renderer/src/contrib-host/types';
import { huddleCopy } from '../copy';

/** How the transcript says each of the huddle's tool calls. */
const HUDDLE_TOOL_WORDS: Record<string, ToolWords> = {
  huddle_start: [huddleCopy.tools.huddle_start.done, huddleCopy.tools.huddle_start.doing],
  huddle_add: [huddleCopy.tools.huddle_add.done, huddleCopy.tools.huddle_add.doing],
  huddle_remove: [huddleCopy.tools.huddle_remove.done, huddleCopy.tools.huddle_remove.doing, (arg) => arg('member') || huddleCopy.tools.huddle_remove.unnamed],
  huddle_end: [huddleCopy.tools.huddle_end.done, huddleCopy.tools.huddle_end.doing],
  huddle_tell: [huddleCopy.tools.huddle_tell.done, huddleCopy.tools.huddle_tell.doing, (arg) => arg('member') || huddleCopy.tools.huddle_tell.unnamed],
  huddle_post: [huddleCopy.tools.huddle_post.done, huddleCopy.tools.huddle_post.doing],
  huddle_ask: [huddleCopy.tools.huddle_ask.done, huddleCopy.tools.huddle_ask.doing, (arg) => arg('member') || huddleCopy.tools.huddle_ask.unnamed],
  huddle_reply: [huddleCopy.tools.huddle_reply.done, huddleCopy.tools.huddle_reply.doing],
  huddle_ask_user: [huddleCopy.tools.huddle_ask_user.done, huddleCopy.tools.huddle_ask_user.doing],
  huddle_user_answered: [huddleCopy.tools.huddle_user_answered.done, huddleCopy.tools.huddle_user_answered.doing],
  huddle_done: [huddleCopy.tools.huddle_done.done, huddleCopy.tools.huddle_done.doing],
  huddle_suggest: [huddleCopy.tools.huddle_suggest.done, huddleCopy.tools.huddle_suggest.doing],
  huddle_hatch: [huddleCopy.tools.huddle_hatch.done, huddleCopy.tools.huddle_hatch.doing, (arg) => arg('name') || huddleCopy.tools.huddle_hatch.unnamed],
  huddle_experts: [huddleCopy.tools.huddle_experts.done, huddleCopy.tools.huddle_experts.doing]
};

/** What the huddle gives the chat slots for its tools: their words, the line that folds hatching, and the line while a plan is written. */
export const HUDDLE_TOOL_SLOTS: Pick<ChatSlots, 'toolWords' | 'toolGroups' | 'draftLabels'> = {
  toolWords: HUDDLE_TOOL_WORDS,
  toolGroups: [{ tools: ['huddle_hatch'], label: huddleCopy.hatchedGroup }],
  draftLabels: { huddle_start: huddleCopy.planDraft }
};
