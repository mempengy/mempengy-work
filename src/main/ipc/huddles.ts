import { PRESET_HATS } from '../../shared/hats'
import type { Handlers, Deps } from './types'

/** The huddle channels. Calls from the window are the user's own choice, so none of them asks for approval. */
export function huddleHandlers(deps: Deps): Pick<Handlers, Extract<keyof Handlers, `huddle:${string}` | 'hats:list'>> {
  const { huddleService: service, huddles } = deps
  return {
    'hats:list': () => PRESET_HATS,
    'huddle:get': (_e, threadId) => service.info(threadId),
    'huddle:names': (_e, threadId) => service.memberNames(threadId),
    'huddle:start': (_e, threadId, goal, hatIds) => {
      service.start(threadId, goal, hatIds)
      return service.info(threadId)!
    },
    'huddle:add': (_e, threadId, hatId) => {
      service.addMember(threadId, hatId)
      return service.info(threadId)!
    },
    'huddle:remove': (_e, threadId, name) => {
      service.remove(threadId, name)
      return service.info(threadId)
    },
    'huddle:tell': (_e, threadId, name, text) => service.tell(threadId, name, text),
    'huddle:mentionInComment': (_e, threadId, name, commentId) => service.mentionInComment(threadId, name, commentId),
    'huddle:end': (_e, threadId) => {
      const h = huddles.active(threadId)
      if (h) service.end(h.id, 'user')
    },
    'huddle:stop': (_e, threadId) => {
      const h = huddles.active(threadId)
      if (h) service.stopAll(h.id)
    },
    'huddle:resume': (_e, threadId) => {
      const h = huddles.active(threadId)
      if (h) service.resume(h.id)
    },
    'huddle:keepGoing': (_e, threadId) => {
      const h = huddles.active(threadId)
      if (h) service.keepGoing(h.id)
    }
  }
}
