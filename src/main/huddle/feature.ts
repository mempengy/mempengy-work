/**
 * The huddle as the rest of the main process sees it. It gives the core what a `contrib/` feature would (tools, run hooks,
 * handlers), and a few things only it needs: authorship of documents, claims on them, and copies for forked chats.
 */
import { memberActor, memberIdOf, type Actor } from '../../shared/actor';
import { copy } from '../../themes/active';
import type { ArtifactStore } from '../artifacts';
import { ClaimStore } from '../claims';
import type { CommentStore } from '../comments';
import type { ThreadStore } from '../db';
import type { RunCoordinator } from '../runs';
import type { SessionStore } from '../sessions';
import type { Settings } from '../settings';
import type { UsageStore } from '../usage';
import { ChatHatStore, HatStore, TeamStore, hatLookup } from './hat-store';
import { huddleHandlers } from './ipc';
import { huddleRunHooks } from './run-hooks';
import { HuddleService } from './service';
import { HuddleStore } from './store';
import { huddleTools } from './tools';

export function createHuddle({ threads, settings }: { threads: ThreadStore; settings: Settings }) {
  const huddles = new HuddleStore(threads.db);
  const hats = new HatStore(threads.db);
  const teams = new TeamStore(threads.db);
  const chatHats = new ChatHatStore(threads.db, hats);
  const hatOf = hatLookup(hats, chatHats);
  const claims = new ClaimStore(threads.db, (a) => huddles.member(memberIdOf(a) ?? '')?.name ?? copy.system.notifications.member);
  // The last thing each chat said in its latest run: a facilitator's summary is what it writes when a huddle ends.
  const lastSaid = new Map<string, string>();
  // The service is made once the run coordinator exists (it starts runs); tools and hooks reach it through this.
  let service: HuddleService | undefined;
  const membersOf = (chat: string) => huddles.ofThread(chat).flatMap((h) => huddles.everyMember(h.id));

  /** A member's writes are signed by the member; everything else is the persona's. */
  const actorOf = (id: string): Actor => (huddles.member(id) ? memberActor(id) : 'persona');

  const people: ArtifactStore['people'] = {
    nameOf: (a) => (a === 'persona' ? settings.profile.personaName : huddles.member(memberIdOf(a) ?? '')?.name),
    find: (chat, name) => {
      const n = name.toLowerCase();
      if (n === settings.profile.personaName.toLowerCase()) {
        return 'persona';
      }

      const userName = settings.profile.userName.trim().toLowerCase();
      if (userName && n === userName) {
        return 'user';
      }

      // The latest of two members with one name.
      const m = membersOf(chat)
        .reverse()
        .find((x) => x.name.toLowerCase() === n);

      return m && memberActor(m.threadId);
    },
    names: (chat) => [...new Set([settings.profile.personaName, ...membersOf(chat).map((m) => m.name)])]
  };

  return {
    actorOf,
    people,
    claiming: {
      store: claims,
      huddleOn: (id: string) => !!huddles.active(id),
      changed: (id: string) => {
        const h = huddles.active(id);
        if (h) {
          service?.publish(h.id);
        }
      }
    },
    tools: () => (service && settings.huddleEnabled ? huddleTools(service, { hatch: settings.huddleHatch }) : []),
    hooks: huddleRunHooks({ huddles, threads, hatOf, defaultPermission: () => settings.permissionMode, service: () => service }),
    callRefused: (id: string) => service?.overBudget(id) ?? false,
    turnEnded: (id: string, text: string) => void lastSaid.set(id, text),
    /** What deleting and forking a chat need. */
    threadDeps: { huddles, chatHats, huddleChats: (id: string) => huddles.allMembers(id).map((m) => m.threadId) },
    /** Makes the service, picks up what the last quit left, and returns the window's handlers. */
    start(d: { artifacts: ArtifactStore; comments: CommentStore; runs: RunCoordinator; sessions: SessionStore; usage: UsageStore }) {
      const started = (service = new HuddleService({
        huddles,
        threads,
        artifacts: d.artifacts,
        comments: d.comments,
        runs: d.runs,
        claims,
        hatOf,
        chatHats,
        hatchEnabled: () => settings.huddleHatch,
        hatchLimit: () => settings.huddleHatchLimit,
        usage: (ids, since) => d.usage.spentBy(ids, since),
        personaName: () => settings.profile.personaName,
        userName: () => settings.profile.userName,
        maxParallelAgents: () => settings.maxParallelAgents,
        budget: () => settings.huddleBudget,
        summaryOf: (id) => lastSaid.get(id) ?? '',
        recordUser: (id, text, replyTo, focusHatId) => void d.sessions.user(id, text, [], null, true, replyTo, focusHatId),
        emit: (id, ev) => d.sessions.emit(id, ev)
      }));
      started.recover();

      return huddleHandlers({ service: started, huddles, hats, chatHats, teams });
    }
  };
}

export type Huddle = ReturnType<typeof createHuddle>;
