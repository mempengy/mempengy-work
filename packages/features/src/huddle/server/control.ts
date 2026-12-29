// The huddle's side where no agent is: what a window reads and changes of experts, teams and a chat's huddle at rest. Each call reads
// the records again, as another server or a container may have written them since.
import { implementPart, type ControlContext, type ControlHalf } from '@mempengy/feature-api/main';
import { agentIdOf, DEFAULT_PERSONA } from '@mempengy/shared/feature-api/shared';
import { PRESET_HATS } from '@mempengy/shared/features/huddle/common/hats';
import { huddleContract } from '@mempengy/shared/features/huddle/common/ipc';
import { huddleData } from '../data';
import { ChatHatStore, expertNamesOf, hatLookup, HatStore, TeamStore } from './hat-store';
import { huddleInfo } from './info';
import { HuddleRecords } from './records';
import { HuddleSettingsStore } from './settings';
import { HuddleStore } from './store';

type Core = NonNullable<ControlContext['core']>;

async function openStores(context: ControlContext, { settings }: Core) {
  const kept = context.dataClient(huddleData.operations);
  // Nothing done here adds a row with a counted id, so no block of ids is reserved.
  const records = new HuddleRecords(kept, await kept.rows.load());
  const huddles = new HuddleStore(records, () => undefined);
  const hats = new HatStore(records, () => settings.profile.personaName || DEFAULT_PERSONA);
  const chatHats = new ChatHatStore(records, hats);

  return { records, huddles, hats, chatHats, teams: new TeamStore(records) };
}

type Stores = Awaited<ReturnType<typeof openStores>>;

/** The chat's huddle as a window shows it while nobody works in it. */
async function infoAtRest({ huddles, hats, chatHats }: Stores, { appData, settings }: Core, threadId: string) {
  const huddle = huddles.active(threadId);
  if (!huddle) {
    return null;
  }

  const spent = await appData.usage.spentBy([threadId, ...huddles.members(huddle.id).map((member) => member.threadId)], huddle.startedAt);

  return huddleInfo(
    {
      huddles,
      nameOf: (actor) => (actor === 'persona' ? settings.profile.personaName : (huddles.member(agentIdOf(actor) ?? '')?.name ?? '')),
      artifacts: { list: async () => [] },
      usage: () => spent,
      hatOf: hatLookup(hats, chatHats),
      doing: () => '',
      budgetReached: () => false,
      claimsCache: new Map(),
      holdersCache: new Map()
    },
    huddle.id
  );
}

export function huddleControl(context: ControlContext): ControlHalf {
  const core = context.core!;
  /** Runs one call on records read for it, and waits for what it wrote. */
  const withStores = async <Result>(work: (stores: Stores) => Result | Promise<Result>): Promise<Result> => {
    const stores = await openStores(context, core);
    const result = await work(stores);
    await stores.records.flush();

    return result;
  };

  const settingsStore = () => new HuddleSettingsStore(context.settings);
  const nothing = () => undefined;

  return {
    isNameTaken: (name) => withStores(({ hats, chatHats }) => expertNamesOf(hats, chatHats)(name)),
    ipc: implementPart(huddleContract, {
      listHats: (threadId) => withStores(({ hats, chatHats }) => [...PRESET_HATS, ...hats.list(), ...(threadId ? chatHats.list(threadId) : [])]),
      promoteHat: (threadId, hatId) => withStores(({ chatHats }) => chatHats.promote(threadId, hatId)),
      saveHat: (input) => withStores(({ hats }) => hats.save(input)),
      removeHat: (id) => withStores(({ hats }) => hats.remove(id)),
      listTeams: () => withStores(({ teams }) => teams.list()),
      saveTeam: (team) => withStores(({ teams }) => teams.save(team)),
      removeTeam: (id) => withStores(({ teams }) => teams.remove(id)),
      settings: () => settingsStore().get(),
      updateSettings: (patch) => settingsStore().update(patch),
      get: (threadId) => withStores((stores) => infoAtRest(stores, core, threadId)),
      names: (threadId) => withStores(({ huddles }) => Object.fromEntries(huddles.allMembers(threadId).map((member) => [member.threadId, member.name]))),
      // The expert a chat talks to on its own; a running huddle takes over.
      focus: (threadId) =>
        withStores(({ huddles, hats, chatHats }) => {
          const hatId = huddles.focus(threadId);
          const hat = hatId && !huddles.active(threadId) ? hatLookup(hats, chatHats)(hatId, threadId) : undefined;

          return hat ? { hatId: hat.id, name: hat.name } : null;
        }),
      clearFocus: (threadId) => withStores(({ huddles }) => huddles.setFocus(threadId, null)),
      replying: () => [],
      stopFollowUp: nothing,
      stop: nothing,
      forceStop: nothing
    })
  };
}
