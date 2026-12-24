import type { Hat } from '../../shared/huddle/hats';
import type { Handlers } from '../ipc/types';
import type { ChatHatStore, HatStore, TeamStore } from './hat-store';
import type { HuddleService } from './service';
import type { HuddleSettingsStore } from './settings';
import type { HuddleStore } from './store';

export type HuddleHandlers = Pick<Handlers, Extract<keyof Handlers, `huddle:${string}` | `hats:${string}` | `teams:${string}`>>;

/** The huddle channels. Calls from the window are the user's own choice, so none of them asks for approval. */
export function huddleHandlers({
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
}): HuddleHandlers {
  /** A handler for something the user does to the chat's huddle; nothing happens when the chat has none. */
  const onActive = (act: (huddleId: string) => void) => (_e: unknown, threadId: string) => {
    const huddle = huddles.active(threadId);
    if (huddle) {
      act(huddle.id);
    }
  };

  return {
    'hats:list': (_e, threadId) => hatsOf(threadId),
    'hats:promote': (_e, threadId, hatId) => chatHats.promote(threadId, hatId),
    'hats:save': (_e, input) => hats.save(input),
    'hats:remove': (_e, id) => hats.remove(id),
    'teams:list': () => teams.list(),
    'teams:save': (_e, team) => teams.save(team),
    'teams:remove': (_e, id) => teams.remove(id),
    'huddle:get': (_e, threadId) => service.info(threadId),
    'huddle:names': (_e, threadId) => service.memberNames(threadId),
    'huddle:start': (_e, threadId, goal, hatIds) => {
      service.start(threadId, goal, hatIds);

      return service.info(threadId)!;
    },
    'huddle:add': (_e, threadId, hatId) => {
      service.addMember(threadId, hatId);

      return service.info(threadId)!;
    },
    'huddle:remove': (_e, threadId, name) => {
      service.remove(threadId, name);

      return service.info(threadId);
    },
    'huddle:settings': () => huddleSettings.get(),
    'huddle:updateSettings': (_e, patch) => huddleSettings.update(patch),
    'huddle:focus': (_e, threadId) => service.focusOf(threadId),
    'huddle:clearFocus': (_e, threadId) => service.clearFocus(threadId),
    'huddle:replying': (_e, threadId) => service.replyingNames(threadId),
    'huddle:stopFollowUp': (_e, threadId, memberThreadId) => service.stopFollowUp(threadId, memberThreadId),
    'huddle:answer': (_e, threadId, answers) => service.answerQuestions(threadId, answers),
    'huddle:end': onActive((huddleId) => service.end(huddleId)),
    'huddle:stop': onActive((huddleId) => service.stopAll(huddleId)),
    'huddle:resume': onActive((huddleId) => service.resume(huddleId)),
    'huddle:forceStop': onActive((huddleId) => service.forceStop(huddleId)),
    'huddle:release': (_e, threadId, claim) => service.releaseClaim(threadId, claim),
    'huddle:keepGoing': onActive((huddleId) => service.keepGoing(huddleId)),
    'huddle:removeLimit': onActive((huddleId) => service.removeLimit(huddleId))
  };
}
