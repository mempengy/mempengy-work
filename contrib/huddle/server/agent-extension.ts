import type { AgentExtension } from '../../../src/main/agent/extension';
import type { HuddleService } from './service';
import { HATCH_NOTE, HUDDLE_NOTE } from './prompts';

/** What the huddle adds to every agent: when to start a session, the tools only its members have, and the end of its budget. */
export function huddleAgentExtension(service: () => Pick<HuddleService, 'overBudget' | 'hasExpert'> | undefined): AgentExtension {
  return {
    // The tools are not there when Huddle is switched off in Settings.
    promptNote: (toolNames) => (toolNames.has('huddle_start') ? HUDDLE_NOTE + (toolNames.has('huddle_hatch') ? HATCH_NOTE : '') : ''),
    roleOnlyTools: {
      names: ['huddle_post', 'huddle_ask', 'huddle_reply', 'huddle_done', 'huddle_suggest'],
      instead: 'Only the members of a Huddle session post, ask and reply in it.'
    },
    // The check at the end of a run comes too late for a run that goes on for many calls, or for several that go on at once.
    refusalFor: (threadId) => (service()?.overBudget(threadId) ? 'Paused: the Huddle session used its token budget.' : undefined),
    // Adding an expert who is already in costs nothing: the tool refuses it. A removal in the same step would free the place first.
    isSureToFail: (threadId, { name, args, stepToolNames }) =>
      name === 'huddle_add' && !stepToolNames.includes('huddle_remove') && !!service()?.hasExpert(threadId, String(args.hat ?? ''))
  };
}
