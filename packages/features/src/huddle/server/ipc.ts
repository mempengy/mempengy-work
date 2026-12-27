import type { Hat } from '@mempengy/shared/features/huddle/common/hats';
import { implement, type FeatureIpc } from '@mempengy/feature-api/main';
import { huddleContract } from '@mempengy/shared/features/huddle/common/ipc';
import type { ChatHatStore, HatStore, TeamStore } from './hat-store';
import type { HuddleService } from './service';
import type { HuddleSettingsStore } from './settings';
import type { HuddleStore } from './store';

/** The huddle channels. Calls from the window are the user's own choice, so none of them asks for approval. */
export function huddleIpc({
  service,
  huddles,
  hatsOf,
  hats,
  chatHats,
  teams,
  huddleSettings
}: {
  service: HuddleService;
  huddles: HuddleStore;
  hatsOf: (threadId?: string) => Hat[];
  hats: HatStore;
  chatHats: ChatHatStore;
  teams: TeamStore;
  huddleSettings: HuddleSettingsStore;
}): FeatureIpc {
  /** A handler for something the user does to the chat's huddle; nothing happens when the chat has none. */
  const onActive = (act: (huddleId: string) => void) => (threadId: string) => {
    const huddle = huddles.active(threadId);
    if (huddle) {
      act(huddle.id);
    }
  };

  return implement(huddleContract, {
    listHats: (threadId) => hatsOf(threadId),
    promoteHat: (threadId, hatId) => chatHats.promote(threadId, hatId),
    saveHat: (input) => hats.save(input),
    removeHat: (id) => hats.remove(id),
    listTeams: () => teams.list(),
    saveTeam: (team) => teams.save(team),
    removeTeam: (id) => teams.remove(id),
    get: (threadId) => service.info(threadId),
    names: (threadId) => service.memberNames(threadId),
    start: async (threadId, goal, hatIds) => {
      await service.start(threadId, goal, hatIds);

      return service.info(threadId)!;
    },
    add: async (threadId, hatId) => {
      await service.addMember(threadId, hatId);

      return service.info(threadId)!;
    },
    remove: (threadId, name) => {
      service.remove(threadId, name);

      return service.info(threadId);
    },
    settings: () => huddleSettings.get(),
    updateSettings: (patch) => huddleSettings.update(patch),
    focus: (threadId) => service.focusOf(threadId),
    clearFocus: (threadId) => service.clearFocus(threadId),
    replying: (threadId) => service.replyingNames(threadId),
    stopFollowUp: (threadId, memberThreadId) => service.stopFollowUp(threadId, memberThreadId),
    answer: (threadId, answers) => service.answerQuestions(threadId, answers),
    end: onActive((huddleId) => service.end(huddleId)),
    stop: onActive((huddleId) => service.stopAll(huddleId)),
    resume: onActive((huddleId) => service.resume(huddleId)),
    forceStop: onActive((huddleId) => service.forceStop(huddleId)),
    release: (threadId, claim) => service.releaseClaim(threadId, claim),
    keepGoing: onActive((huddleId) => service.keepGoing(huddleId)),
    removeLimit: onActive((huddleId) => service.removeLimit(huddleId))
  });
}
