import { tool } from 'langchain'
import { z } from 'zod'
import type { HuddleService } from './service'
import { PRESET_HATS } from '../../shared/huddle/hats'
import { safe, threadOf } from '../agent/tool-helpers'

const hatIds = PRESET_HATS.map((h) => h.id).join(', ')

/**
 * The huddle tools. A member uses the first four to talk to the floor and to the other members; the facilitator (the chat itself)
 * uses the rest to start, change and end a huddle. Each one calls the huddle service, which does the checks and the delivery.
 */
export function huddleTools(service: HuddleService) {
  return [
    tool(
      safe(({ text, mentions }, cfg) => {
        const m = service.post(threadOf(cfg), text, mentions ?? [])
        return `Posted to the floor (message ${m.id}).`
      }),
      {
        name: 'huddle_post',
        description: 'Post to the huddle floor: the facilitator reads it, and any member named in mentions too. Use it for your first take, for a point the whole huddle should weigh, and to tell the facilitator you disagree when a thread is full.',
        schema: z.object({ text: z.string(), mentions: z.array(z.string()).optional().describe('Names of members who should read it too') })
      }
    ),
    tool(
      safe(({ member, question, artifact_id, quote }, cfg) => {
        const m = service.ask(threadOf(cfg), member, question, artifact_id, quote)
        return `Asked ${member} (thread ${m.id}). The answer comes to you as a [Huddle] message.`
      }),
      {
        name: 'huddle_ask',
        description: 'Ask one member a question in a thread of its own. When the question is about a passage, give artifact_id and the exact quote; a comment is left there too.',
        schema: z.object({
          member: z.string().describe('The member name, as the huddle lists it'),
          question: z.string(),
          artifact_id: z.number().optional(),
          quote: z.string().optional().describe('The exact passage the question is about')
        })
      }
    ),
    tool(
      safe(({ thread_id, text }, cfg) => {
        service.reply(threadOf(cfg), thread_id, text)
        return `Replied in thread ${thread_id}.`
      }),
      {
        name: 'huddle_reply',
        description: 'Answer a question from another member in its thread. A thread has a limit of messages; when it is full, say so to the facilitator with huddle_post.',
        schema: z.object({ thread_id: z.number().describe('The thread id from the [Huddle] message'), text: z.string() })
      }
    ),
    tool(
      safe(({ note, status }, cfg) => {
        service.done(threadOf(cfg), note, status ?? 'done')
        return 'Reported to the facilitator.'
      }),
      {
        name: 'huddle_done',
        description: 'Say your part is finished (or that you are blocked), with a one-line note. Call it last.',
        schema: z.object({ note: z.string(), status: z.enum(['done', 'blocked']).optional() })
      }
    ),
    tool(
      safe(({ goal, hats, title }, cfg) => {
        const h = service.start(threadOf(cfg), goal, hats, title)
        return `Huddle started: ${h.goal}. ${service.members(threadOf(cfg))}`
      }),
      {
        name: 'huddle_start',
        description: `Start a huddle: experts join this chat and work on its documents, at a cost in tokens. hats is a list of expert ids: ${hatIds}. The user approves before anything starts. Give it a short title; the user sees the title first and the goal as the full brief.`,
        schema: z.object({ title: z.string().optional().describe('A short title for the huddle, 3 to 8 words, sentence case, no trailing period'), goal: z.string().describe('What the huddle must settle or produce'), hats: z.array(z.string()).min(1).describe(`Expert ids: ${hatIds}`) })
      }
    ),
    tool(
      safe(({ hat }, cfg) => {
        const m = service.addMember(threadOf(cfg), hat)
        return `${m.name} joined the huddle.`
      }),
      {
        name: 'huddle_add',
        description: `Add an expert to the running huddle. hat is an expert id: ${hatIds}. The user approves first.`,
        schema: z.object({ hat: z.string() })
      }
    ),
    tool(
      safe(({ member }, cfg) => {
        service.remove(threadOf(cfg), member)
        return `${member} left the huddle.`
      }),
      {
        name: 'huddle_remove',
        description: 'Remove a member from the huddle. Its run is stopped.',
        schema: z.object({ member: z.string() })
      }
    ),
    tool(
      safe((_input, cfg) => {
        service.endFor(threadOf(cfg))
        return 'The huddle is wrapping up. Members will report, then the summary comes.'
      }),
      {
        name: 'huddle_end',
        description: 'End the huddle once its goal is met. Members wrap up first, and the summary is written for the user.',
        schema: z.object({})
      }
    )
  ]
}
