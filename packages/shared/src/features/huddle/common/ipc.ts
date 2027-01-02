import { defineContract, agentActor, agentIdOf } from '../../../feature-api/contract';
import type { Actor, HatInput } from '../../../feature-api/shared';
import type { Hat } from './hats';
import type { HuddleSettings } from './settings';
import type { HuddleAnswer, HuddleInfo, HuddleTeam } from './types';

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
export const scopeHuddle = (huddle: HuddleInfo | null, scope: (id: string) => string) => {
  if (!huddle) {
    return null;
  }

  const scopeActor = (actor: Actor) => {
    const id = agentIdOf(actor);

    return id ? agentActor(scope(id)) : actor;
  };

  return {
    ...huddle,
    members: huddle.members.map((member) => ({ ...member, threadId: scope(member.threadId) })),
    questions: huddle.questions.map((question) => ({ ...question, askedBy: scopeActor(question.askedBy) })),
    claims: huddle.claims.map((claim) => ({ ...claim, actor: scopeActor(claim.actor) }))
  };
};

export const huddleContract = defineContract<HuddleApi>('huddle', {
  placement: {
    listHats: 'live',
    promoteHat: 'live',
    saveHat: 'live',
    removeHat: 'live',
    listTeams: 'live',
    saveTeam: 'live',
    removeTeam: 'live',
    settings: 'control',
    updateSettings: 'control',
    get: 'live',
    names: 'live',
    focus: 'live',
    clearFocus: 'live',
    start: 'container',
    add: 'container',
    remove: 'container',
    replying: 'live',
    answer: 'container',
    end: 'container',
    resume: 'container',
    keepGoing: 'container',
    release: 'container',
    removeLimit: 'container',
    stopFollowUp: 'live',
    stop: 'live',
    forceStop: 'live'
  },
  // What the user does to push a huddle on: it wakes the facilitator and the experts, whose turns use the chat's model.
  usesModel: ['start', 'add', 'answer', 'end', 'resume', 'keepGoing', 'removeLimit'],
  scoped: {
    listHats: [0],
    promoteHat: [0],
    get: [0],
    names: [0],
    start: [0],
    add: [0],
    remove: [0],
    focus: [0],
    clearFocus: [0],
    replying: [0],
    stopFollowUp: [0, 1],
    answer: [0],
    end: [0],
    stop: [0],
    resume: [0],
    keepGoing: [0],
    release: [0],
    removeLimit: [0],
    forceStop: [0]
  },
  chats: {
    listHats: [0],
    promoteHat: [0],
    get: [0],
    names: [0],
    start: [0],
    add: [0],
    remove: [0],
    focus: [0],
    clearFocus: [0],
    replying: [0],
    stopFollowUp: [0, 1],
    answer: [0],
    end: [0],
    stop: [0],
    resume: [0],
    keepGoing: [0],
    release: [0],
    removeLimit: [0],
    forceStop: [0]
  },
  results: {
    get: scopeHuddle,
    start: (huddle, scope) => scopeHuddle(huddle, scope)!,
    add: (huddle, scope) => scopeHuddle(huddle, scope)!,
    remove: scopeHuddle,
    names: (names, scope) => Object.fromEntries(Object.entries(names).map(([id, name]) => [scope(id), name]))
  }
});
