/**
 * The huddle as the rest of the main process sees it. It gives the core what a `contrib/` feature would (tools, run hooks,
 * handlers), and a few things only it needs: authorship of documents, and claims on them.
 */
import type { DatabaseSync } from 'node:sqlite';
import { type Actor, agentActor, agentIdOf, DEFAULT_PERSONA } from '../../../src/feature-api/shared';
import { huddleCopy } from '../copy';
import { PRESET_HATS } from '../common/hats';
import {
  type ArtifactStore,
  type ClaimAccess,
  ClaimStore,
  createFeatureKysely,
  type FirstPartyFeature,
  locksOf,
  type Settings,
  type ThreadStore,
  type TranscriptStore
} from '../../../src/feature-api/main';
import { HuddleAddressing } from './addressing';
import { dropChatData } from './data';
import { huddleAgentExtension } from './agent-extension';
import { ChatHatStore, HatStore, TeamStore, hatLookup } from './hat-store';
import { huddleIpc } from './ipc';
import { huddleRunHooks } from './run-hooks';
import { readLimitsFrom } from './limits';
import type { HuddleSettingsStore } from './settings';
import { toFeatureEvent } from '../common/events';
import { HuddleService } from './service';
import { HuddleStore } from './store';
import { huddleThreadHooks } from './thread-hooks';
import { huddleTools } from './tools';

/** Who can be named in a chat's documents and comments. */
function peopleOf(huddles: HuddleStore, settings: Settings): ArtifactStore['people'] {
  const membersOf = (chat: string) => huddles.ofThread(chat).flatMap((huddle) => huddles.everyMember(huddle.id));

  return {
    nameOf: (actor) => (actor === 'persona' ? settings.profile.personaName : huddles.member(agentIdOf(actor) ?? '')?.name),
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

      return member && agentActor(member.threadId);
    },
    names: (chat) => [...new Set([settings.profile.personaName, ...membersOf(chat).map((member) => member.name)])]
  };
}

/** The user's own experts and the ones chats hatched. */
function expertStores(db: DatabaseSync, settings: Settings) {
  const hats = new HatStore(db, () => settings.profile.personaName || DEFAULT_PERSONA);

  const chatHats = new ChatHatStore(db, hats);

  return { hats, chatHats, hatOf: hatLookup(hats, chatHats) };
}

/** Whether an expert, in any chat, goes by a name. */
const expertNamesOf = (hats: HatStore, chatHats: ChatHatStore) => (name: string) =>
  [...PRESET_HATS, ...hats.list(), ...chatHats.listAll()].some((hat) => hat.name.toLowerCase() === name.toLowerCase());

/** A member's claims are named after it, and outlast their time while it waits for an answer. */
const claimStoreOf = (db: DatabaseSync, huddles: HuddleStore, isWaiting: (threadId: string) => boolean) => {
  const claims = new ClaimStore(
    createFeatureKysely(db),
    (actor) => huddles.member(agentIdOf(actor) ?? '')?.name ?? huddleCopy.memberNotification,
    Date.now,
    (actor) => isWaiting(agentIdOf(actor) ?? '')
  );
  claims.advice = {
    inLine: 'work on another part, or end your turn without calling huddle_done. Do not try again before that.',
    busy: 'Work on another part, or ask them with huddle_ask.'
  };

  return claims;
};

/** Claims matter while a huddle works in the chat, and the window shows who holds them with the huddle. */
const claimingOf = (huddles: HuddleStore, store: ClaimStore, publish: (huddleId: string) => void): ClaimAccess => ({
  store,
  areRequired: (id) => !!huddles.active(id),
  changed: (id) => {
    const huddle = huddles.active(id);
    if (huddle) {
      publish(huddle.id);
    }
  }
});

/** How the tools that list and read chats say a chat is a member's. */
const describeChatOf = (huddles: HuddleStore) => (threadId: string) => {
  const member = huddles.member(threadId);

  return member ? `member:${member.name}${member.status ? ` [${member.status}]` : ''}` : undefined;
};

/** A member's writes are signed by the member; everything else is the persona's. */
const actorFor =
  (huddles: HuddleStore) =>
  (id: string): Actor =>
    huddles.member(id) ? agentActor(id) : 'persona';

/** The huddle's tools: none while huddles are off, and the facilitator's hatching only when the user allows it. */
const toolsOf = (service: HuddleService | undefined, huddleSettings: HuddleSettingsStore) =>
  service && huddleSettings.get().isEnabled ? huddleTools(service, { hatch: huddleSettings.get().canHatch }) : [];

export interface HuddleParts {
  /** The app's database: the claims on documents are kept there. */
  db: DatabaseSync;
  /** The huddle's own database (see `steps.ts`). */
  database: DatabaseSync;
  threads: ThreadStore;
  transcripts: TranscriptStore;
  settings: Settings;
  /** The huddle's own settings: a file of its own, not a field of `settings`. */
  huddleSettings: HuddleSettingsStore;
}

export function createHuddle({ db, database, threads, transcripts, settings, huddleSettings }: HuddleParts): FirstPartyFeature {
  const huddles = new HuddleStore(database, (threadId) => threads.setKind(threadId, 'agent'));
  const teams = new TeamStore(database);
  const { hats, chatHats, hatOf } = expertStores(database, settings);
  const claims = claimStoreOf(db, huddles, (threadId) => !!service?.isWaiting(threadId) || huddles.hasInbox(threadId));
  const claiming = claimingOf(huddles, claims, (huddleId) => service?.publish(huddleId));
  // The last thing each chat said in its latest run (a facilitator's summary is what it writes when a huddle ends). The service is made once the run coordinator exists, as it starts runs.
  const lastSaid = new Map<string, string>();
  let service: HuddleService | undefined;
  let addressing: HuddleAddressing | undefined;
  const hatsOf = (id?: string) => [...PRESET_HATS, ...hats.list(), ...(id ? chatHats.list(id) : [])];

  return {
    id: 'huddle',
    actorOf: actorFor(huddles),
    isNameTaken: expertNamesOf(hats, chatHats),
    people: peopleOf(huddles, settings),
    claiming,
    describeChat: describeChatOf(huddles),
    changed: huddleSettings.toolsChanged,
    tools: () => toolsOf(service, huddleSettings),
    hooks: huddleRunHooks({
      huddles,
      threads,
      hatOf,
      hatsOf,
      defaultPermission: () => settings.permissionMode,
      personaName: () => settings.profile.personaName || DEFAULT_PERSONA,
      service: () => service,
      addressing: () => addressing
    }),
    agentExtension: huddleAgentExtension(() => service),
    listen: (bus) => void bus.on('turnEnded', ({ threadId, text }) => lastSaid.set(threadId, text)),
    threadHooks: huddleThreadHooks({
      huddles,
      chatHats,
      transcripts,
      drop: (threadId) => dropChatData(database, threadId),
      forget: (id) => {
        service?.forget(id);
        lastSaid.delete(id);
      }
    }),
    /** Makes the service, picks up what the last quit left, and returns the window's handlers. */
    start(deps) {
      deps.artifacts.locks = locksOf(claims, claiming.changed);
      const usageCache = new Map<string, number>();
      const readUsage = (ids: string[], since: number) => {
        const key = `${since}:${ids.join(',')}`;
        void deps.usage.spentBy(ids, since).then((value) => usageCache.set(key, value));

        return usageCache.get(key) ?? 0;
      };
      const transcriptCache = new Map<string, import('../../../src/feature-api/shared').ThreadItem[]>();
      const readTranscript = (id: string) => {
        void transcripts.load(id).then((items) => transcriptCache.set(id, items));

        return transcriptCache.get(id) ?? [];
      };
      const started = new HuddleService({
        huddles,
        threads,
        artifacts: deps.artifacts,
        comments: deps.comments,
        runs: deps.runs,
        claims,
        hatOf,
        chatHats,
        hatchEnabled: () => huddleSettings.get().canHatch,
        usage: readUsage,
        personaName: () => settings.profile.personaName,
        userName: () => settings.profile.userName,
        ...readLimitsFrom(settings, huddleSettings),
        summaryOf: (id) => lastSaid.get(id) ?? '',
        recordUser: (id, text, replyTo, focusHatId) =>
          void deps.sessions.user(id, text, { attachments: [], checkpointId: null, quiet: true, replyTo, focusHatId }),
        transcriptOf: readTranscript,
        emit: (id, ev) => deps.sessions.emit(id, toFeatureEvent(ev))
      });
      service = started;
      addressing = new HuddleAddressing({
        service: started,
        huddles,
        hatsOf,
        personaName: () => settings.profile.personaName,
        isEnabled: () => huddleSettings.get().isEnabled
      });
      started.recover();

      return huddleIpc({ service: started, huddles, hatsOf, hats, chatHats, teams, huddleSettings });
    }
  };
}
