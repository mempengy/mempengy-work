import { PRESET_HATS } from '../../shared/huddle/hats';
import type { Handlers } from '../ipc/types';
import type { ChatHatStore, HatStore, TeamStore } from './hat-store';
import type { HuddleService } from './service';
import type { HuddleStore } from './store';

export type HuddleHandlers = Pick<Handlers, Extract<keyof Handlers, `huddle:${string}` | `hats:${string}` | `teams:${string}`>>;

/** The huddle channels. Calls from the window are the user's own choice, so none of them asks for approval. */
export function huddleHandlers({
  service,
  huddles,
  hats,
  chatHats,
  teams
}: {
  service: HuddleService;
  huddles: HuddleStore;
  hats: HatStore;
  chatHats: ChatHatStore;
  teams: TeamStore;
}): HuddleHandlers {
  return {
    'hats:list': (_e, threadId) => [...PRESET_HATS, ...hats.list(), ...(threadId ? chatHats.list(threadId) : [])],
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
    'huddle:tell': (_e, threadId, name, text) => service.tell(threadId, name, text),
    'huddle:say': (_e, threadId, names, text) => service.say(threadId, names, text),
    'huddle:mentionInComment': (_e, threadId, name, commentId) => service.mentionInComment(threadId, name, commentId),
    'huddle:consult': (_e, threadId, hatId, text) => service.consult(threadId, hatId, text),
    'huddle:focus': (_e, threadId) => service.focusOf(threadId),
    'huddle:clearFocus': (_e, threadId) => service.clearFocus(threadId),
    'huddle:replying': (_e, threadId) => service.replyingNames(threadId),
    'huddle:end': (_e, threadId) => {
      const huddle = huddles.active(threadId);
      if (huddle) {
        service.end(huddle.id, 'user');
      }
    },
    'huddle:stop': (_e, threadId) => {
      const huddle = huddles.active(threadId);
      if (huddle) {
        service.stopAll(huddle.id);
      }
    },
    'huddle:resume': (_e, threadId) => {
      const huddle = huddles.active(threadId);
      if (huddle) {
        service.resume(huddle.id);
      }
    },
    'huddle:forceStop': (_e, threadId) => {
      const huddle = huddles.active(threadId);
      if (huddle) {
        service.forceStop(huddle.id);
      }
    },
    'huddle:keepGoing': (_e, threadId) => {
      const huddle = huddles.active(threadId);
      if (huddle) {
        service.keepGoing(huddle.id);
      }
    }
  };
}
