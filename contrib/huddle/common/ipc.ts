import { defineContract } from '../../../src/shared/contrib';
import type { Actor } from '../../../src/shared/actor';
import type { Hat } from './hats';
import type { HuddleSettings } from './settings';
import type { HuddleAnswer, HuddleInfo, HuddleTeam } from './types';
import type { HatInput } from '../../../src/shared/ipc/chats';

/** The huddle: its experts, teams and the conversation with them. */
export interface HuddleApi {
  /** The expert roles a huddle can use (custom ones join in Phase 4). */
  listHats: (threadId?: string) => Hat[];
  /** Makes an expert hatched in this chat a permanent one. Its members in the chat's huddles keep it. */
  promoteHat: (threadId: string, hatId: string) => Hat;
  /** Makes or changes one of the user's own experts. */
  saveHat: (hat: HatInput) => Hat;
  removeHat: (id: string) => void;
  listTeams: () => HuddleTeam[];
  saveTeam: (team: { id?: string; name: string; hatIds: string[] }) => HuddleTeam;
  removeTeam: (id: string) => void;
  /** What the user chose about huddles, kept in the huddle's own file. */
  settings: () => HuddleSettings;
  /** Keeps each field of the patch that is valid, and answers with all of them. */
  updateSettings: (patch: Partial<HuddleSettings>) => HuddleSettings;
  /** The chat's running huddle, or null. */
  get: (threadId: string) => HuddleInfo | null;
  /** Member thread id to name, for every member the chat has had. */
  names: (threadId: string) => Record<string, string>;
  start: (threadId: string, goal: string, hatIds: string[]) => HuddleInfo;
  add: (threadId: string, hatId: string) => HuddleInfo;
  remove: (threadId: string, name: string) => HuddleInfo | null;
  /** The expert the user is talking to: a message with no @ goes to it. Null when none. */
  focus: (threadId: string) => { hatId: string; name: string } | null;
  clearFocus: (threadId: string) => void;
  /** The experts the user asked who have not replied yet, in the order asked. */
  replying: (threadId: string) => string[];
  /** Stops the experts answering a follow-up: the one given, or every one the chat waits for. */
  stopFollowUp: (threadId: string, memberThreadId?: string) => void;
  /** Answers questions the experts asked the user. */
  answer: (threadId: string, answers: HuddleAnswer[]) => void;
  end: (threadId: string) => void;
  stop: (threadId: string) => void;
  resume: (threadId: string) => void;
  keepGoing: (threadId: string) => void;
  release: (threadId: string, claim: { artifactId: number; part: string; actor: Actor; blockId?: string }) => void;
  removeLimit: (threadId: string) => void;
  /** Stops every run of the huddle at once and ends it with no summary, so no more tokens are spent. */
  forceStop: (threadId: string) => void;
}

/** The huddle's channels. The window calls them through `contribClient(huddleContract)`. */
export const huddleContract = defineContract<HuddleApi>('huddle');
