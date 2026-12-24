import type { Actor } from '../actor';
import type { Hat } from './hats';
import type { HuddleSettings } from './settings';
import type { HuddleAnswer, HuddleInfo, HuddleTeam } from './types';
import type { HatInput } from '../ipc/chats';

/** The huddle: its experts, teams and the conversation with them. */
export interface HuddleIpc {
  /** The expert roles a huddle can use (custom ones join in Phase 4). */
  'hats:list': (threadId?: string) => Hat[];
  /** Makes an expert hatched in this chat a permanent one. Its members in the chat's huddles keep it. */
  'hats:promote': (threadId: string, hatId: string) => Hat;
  /** Makes or changes one of the user's own experts. */
  'hats:save': (hat: HatInput) => Hat;
  'hats:remove': (id: string) => void;
  'teams:list': () => HuddleTeam[];
  'teams:save': (team: { id?: string; name: string; hatIds: string[] }) => HuddleTeam;
  'teams:remove': (id: string) => void;
  /** What the user chose about huddles, kept in the huddle's own file. */
  'huddle:settings': () => HuddleSettings;
  /** Keeps each field of the patch that is valid, and answers with all of them. */
  'huddle:updateSettings': (patch: Partial<HuddleSettings>) => HuddleSettings;
  /** The chat's running huddle, or null. */
  'huddle:get': (threadId: string) => HuddleInfo | null;
  /** Member thread id to name, for every member the chat has had. */
  'huddle:names': (threadId: string) => Record<string, string>;
  'huddle:start': (threadId: string, goal: string, hatIds: string[]) => HuddleInfo;
  'huddle:add': (threadId: string, hatId: string) => HuddleInfo;
  'huddle:remove': (threadId: string, name: string) => HuddleInfo | null;
  /** The expert the user is talking to: a message with no @ goes to it. Null when none. */
  'huddle:focus': (threadId: string) => { hatId: string; name: string } | null;
  'huddle:clearFocus': (threadId: string) => void;
  /** The experts the user asked who have not replied yet, in the order asked. */
  'huddle:replying': (threadId: string) => string[];
  /** Stops the experts answering a follow-up: the one given, or every one the chat waits for. */
  'huddle:stopFollowUp': (threadId: string, memberThreadId?: string) => void;
  /** Answers questions the experts asked the user. */
  'huddle:answer': (threadId: string, answers: HuddleAnswer[]) => void;
  'huddle:end': (threadId: string) => void;
  'huddle:stop': (threadId: string) => void;
  'huddle:resume': (threadId: string) => void;
  'huddle:keepGoing': (threadId: string) => void;
  'huddle:release': (threadId: string, claim: { artifactId: number; part: string; actor: Actor; blockId?: string }) => void;
  'huddle:removeLimit': (threadId: string) => void;
  /** Stops every run of the huddle at once and ends it with no summary, so no more tokens are spent. */
  'huddle:forceStop': (threadId: string) => void;
}
