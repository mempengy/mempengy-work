/**
 * The huddle as the rest of the main process sees it. It gives the core what a `contrib/` feature would (tools, run hooks,
 * handlers), and a few things only it needs: authorship of documents, claims on them, and copies for forked chats.
 */
import type { DatabaseSync } from 'node:sqlite';
import { memberActor, memberIdOf, type Actor } from '../../shared/actor';
import { PRESET_HATS } from '../../shared/huddle/hats';
import { copy } from '../../themes/active';
import type { ArtifactStore } from '../artifacts';
import { ClaimStore } from '../claims';
import type { CommentStore } from '../comments';
import type { ThreadStore } from '../db';
import type { RunCoordinator } from '../runs';
import type { SessionStore } from '../sessions';
import type { Settings } from '../settings';
import type { UsageStore } from '../usage';
import { HuddleAddressing } from './addressing';
import { ChatHatStore, HatStore, TeamStore, hatLookup } from './hat-store';
import { huddleHandlers } from './ipc';
import { huddleRunHooks } from './run-hooks';
import { HuddleService } from './service';
import { HuddleStore } from './store';
import { huddleTools } from './tools';

/** Who can be named in a chat's documents and comments. */
function peopleOf(huddles: HuddleStore, settings: Settings): ArtifactStore['people'] {
  const membersOf = (chat: string) => huddles.ofThread(chat).flatMap((huddle) => huddles.everyMember(huddle.id));

  return {
    nameOf: (actor) => (actor === 'persona' ? settings.profile.personaName : huddles.member(memberIdOf(actor) ?? '')?.name),
    find: (chat, name) => {
      const wanted = name.toLowerCase();
      if (wanted === settings.profile.personaName.toLowerCase()) {
        return 'persona';
      }

      const userName = settings.profile.userName.trim().toLowerCase();
      if (userName && wanted === userName) {
        return 'user';
      }

      // The latest of two members with one name.
      const member = membersOf(chat)
        .reverse()
        .find((candidate) => candidate.name.toLowerCase() === wanted);

      return member && memberActor(member.threadId);
    },
    names: (chat) => [...new Set([settings.profile.personaName, ...membersOf(chat).map((member) => member.name)])]
  };
}

export function createHuddle({ db, threads, settings }: { db: DatabaseSync; threads: ThreadStore; settings: Settings }) {
  const huddles = new HuddleStore(db);
  const hats = new HatStore(db);
  const teams = new TeamStore(db);
  const chatHats = new ChatHatStore(db, hats);
  const hatOf = hatLookup(hats, chatHats);
  const claims = new ClaimStore(db, (actor) => huddles.member(memberIdOf(actor) ?? '')?.name ?? copy.system.notifications.member);
  // The last thing each chat said in its latest run: a facilitator's summary is what it writes when a huddle ends.
  const lastSaid = new Map<string, string>();
  // The service is made once the run coordinator exists (it starts runs); tools and hooks reach it through this.
  let service: HuddleService | undefined;
  let addressing: HuddleAddressing | undefined;
  const hatsOf = (id?: string) => [...PRESET_HATS, ...hats.list(), ...(id ? chatHats.list(id) : [])];
  /** A member's writes are signed by the member; everything else is the persona's. */
  const actorOf = (id: string): Actor => (huddles.member(id) ? memberActor(id) : 'persona');
  const people = peopleOf(huddles, settings);

  return {
    actorOf,
    people,
    claiming: {
      store: claims,
      huddleOn: (id: string) => !!huddles.active(id),
      changed: (id: string) => {
        const huddle = huddles.active(id);
        if (huddle) {
          service?.publish(huddle.id);
        }
      }
    },
    tools: () => (service && settings.huddleEnabled ? huddleTools(service, { hatch: settings.huddleHatch }) : []),
    hooks: huddleRunHooks({ huddles, threads, hatOf, defaultPermission: () => settings.permissionMode, service: () => service, addressing: () => addressing }),
    callRefused: (id: string) => service?.overBudget(id) ?? false,
    turnEnded: (id: string, text: string) => void lastSaid.set(id, text),
    /** What deleting and forking a chat need. */
    threadDeps: { huddles, chatHats, huddleChats: (id: string) => huddles.allMembers(id).map((member) => member.threadId) },
    /** Makes the service, picks up what the last quit left, and returns the window's handlers. */
    start(deps: { artifacts: ArtifactStore; comments: CommentStore; runs: RunCoordinator; sessions: SessionStore; usage: UsageStore }) {
      const started = new HuddleService({
        huddles,
        threads,
        artifacts: deps.artifacts,
        comments: deps.comments,
        runs: deps.runs,
        claims,
        hatOf,
        chatHats,
        hatchEnabled: () => settings.huddleHatch,
        hatchLimit: () => settings.huddleHatchLimit,
        usage: (ids, since) => deps.usage.spentBy(ids, since),
        personaName: () => settings.profile.personaName,
        userName: () => settings.profile.userName,
        maxParallelAgents: () => settings.maxParallelAgents,
        budget: () => settings.huddleBudget,
        summaryOf: (id) => lastSaid.get(id) ?? '',
        recordUser: (id, text, replyTo, focusHatId) =>
          void deps.sessions.user(id, text, { attachments: [], checkpointId: null, quiet: true, replyTo, focusHatId }),
        emit: (id, ev) => deps.sessions.emit(id, ev)
      });
      service = started;
      addressing = new HuddleAddressing({ service: started, huddles, hatsOf, personaName: () => settings.profile.personaName });
      started.recover();

      return huddleHandlers({ service: started, huddles, hatsOf, hats, chatHats, teams });
    }
  };
}

export type Huddle = ReturnType<typeof createHuddle>;
