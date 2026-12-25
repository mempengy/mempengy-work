import type { ChatSlots } from '../../../src/renderer/src/chat-slots';
import type { ToolWords } from '../../../src/renderer/src/contrib-host/types';
import { copy } from '../../../src/themes/active';

/** How the transcript says each of the huddle's tool calls. */
const HUDDLE_TOOL_WORDS: Record<string, ToolWords> = {
  huddle_start: [copy.chat.tools.huddle_start.done, copy.chat.tools.huddle_start.doing],
  huddle_add: [copy.chat.tools.huddle_add.done, copy.chat.tools.huddle_add.doing],
  huddle_remove: [copy.chat.tools.huddle_remove.done, copy.chat.tools.huddle_remove.doing, (arg) => arg('member') || copy.chat.tools.huddle_remove.unnamed],
  huddle_end: [copy.chat.tools.huddle_end.done, copy.chat.tools.huddle_end.doing],
  huddle_tell: [copy.chat.tools.huddle_tell.done, copy.chat.tools.huddle_tell.doing, (arg) => arg('member') || copy.chat.tools.huddle_tell.unnamed],
  huddle_post: [copy.chat.tools.huddle_post.done, copy.chat.tools.huddle_post.doing],
  huddle_ask: [copy.chat.tools.huddle_ask.done, copy.chat.tools.huddle_ask.doing, (arg) => arg('member') || copy.chat.tools.huddle_ask.unnamed],
  huddle_reply: [copy.chat.tools.huddle_reply.done, copy.chat.tools.huddle_reply.doing],
  huddle_ask_user: [copy.chat.tools.huddle_ask_user.done, copy.chat.tools.huddle_ask_user.doing],
  huddle_user_answered: [copy.chat.tools.huddle_user_answered.done, copy.chat.tools.huddle_user_answered.doing],
  huddle_done: [copy.chat.tools.huddle_done.done, copy.chat.tools.huddle_done.doing],
  huddle_suggest: [copy.chat.tools.huddle_suggest.done, copy.chat.tools.huddle_suggest.doing],
  huddle_hatch: [copy.chat.tools.huddle_hatch.done, copy.chat.tools.huddle_hatch.doing, (arg) => arg('name') || copy.chat.tools.huddle_hatch.unnamed],
  huddle_experts: [copy.chat.tools.huddle_experts.done, copy.chat.tools.huddle_experts.doing]
};

/** What the huddle gives the chat slots for its tools: their words, the line that folds hatching, and the line while a plan is written. */
export const HUDDLE_TOOL_SLOTS: Pick<ChatSlots, 'toolWords' | 'toolGroups' | 'draftLabels'> = {
  toolWords: HUDDLE_TOOL_WORDS,
  toolGroups: [{ tools: ['huddle_hatch'], label: copy.chat.groups.hatched }],
  draftLabels: { huddle_start: copy.chat.drafts.plan }
};
