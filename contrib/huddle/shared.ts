/** The huddle's tools, as the members and the facilitator call them. Starting, adding or removing an expert always asks. */
import { huddleContract } from './common/ipc';
import type { ContribTool, FeatureManifest } from '../../src/feature-api/contract';

const internal = (limits: ContribTool['limits'] = { repeat: 'guard' }): ContribTool => ({ effect: 'internal', chats: ['work'], limits });
const spending: ContribTool = { effect: 'spend', chats: ['work'], limits: { repeat: 'guard' } };

export const huddle: FeatureManifest = {
  id: 'huddle',
  ipc: huddleContract,
  // It signs documents as its members, holds claims on their parts, extends the agent and starts runs, and still reads the app's stores.
  capabilities: ['participants', 'claims', 'agent-extension', 'full-hooks', 'runs', 'core-stores'],
  tools: {
    huddle_post: internal(),
    huddle_ask: internal(),
    huddle_reply: internal(),
    huddle_ask_user: internal(),
    huddle_user_answered: internal(),
    huddle_done: internal(),
    huddle_suggest: internal(),
    huddle_start: spending,
    huddle_add: spending,
    // Only defines an expert; the start or the add that brings it in asks.
    huddle_hatch: internal(),
    huddle_experts: internal({ repeat: 'free' }),
    huddle_tell: internal(),
    // The user decides who is in the session, both ways.
    huddle_remove: spending,
    huddle_end: internal()
  }
};
