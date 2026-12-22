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
        description: 'A short message to the huddle chat: one or two sentences, strictly. The facilitator reads it, and any member named in mentions too. Use it for a mention, a status, a quick acknowledgement ("Let me look into that") when you were asked something that needs work, or a link to a document ([[doc:<id>|<title>]]) where your findings are written. Never put findings, analysis, lists or drafts in a post: they go in a document, and comments or clarifications about a passage go on the document with artifact_comment_add.',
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
        description: 'Ask one member a short question (a sentence or two) in a thread of its own. When the question is about a passage of a document, always give artifact_id and the exact quote: the question is then left as a comment on that passage, where the answer will be too.',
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
        description: 'Answer a question from another member in its thread, in a sentence or two. When the answer needs work, reply at once with a one-line acknowledgement, then reply again with the result. If the question was about a passage, the answer is also left on its comment. Put anything long in a document and link it. A thread has a limit of messages; when it is full, say so to the facilitator with huddle_post.',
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
      safe(({ member, text }, cfg) => {
        service.direct(threadOf(cfg), member, text)
        return `Sent to ${member}. Its answer reaches the chat on its own; do not wait for it or repeat it.`
      }),
      {
        name: 'huddle_tell',
        description: 'Moderate: send a short message to one expert of the running huddle, in your own words, to route a question to the right one, settle a disagreement or unblock it. Use it only when it adds value; the expert answers in the chat itself.',
        schema: z.object({ member: z.string().describe('The expert name, as the huddle lists it'), text: z.string().describe('One or two sentences') })
      }
    ),
    tool(
      safe(({ goal, hats, title, first_take }, cfg) => {
        const h = service.start(threadOf(cfg), goal, hats, title, first_take)
        const late = service.onCallNames(threadOf(cfg))
        return `Huddle started: ${h.goal}. ${service.members(threadOf(cfg))}${late.length ? ` On call, waiting for you: ${late.join(', ')}. Call each with huddle_tell once the documents they work on exist.` : ''} Do not answer the question yourself and say nothing about the huddle: the experts do the work and their messages appear in the chat. End your turn now with no text, and wait for their [Huddle] messages.`
      }),
      {
        name: 'huddle_start',
        description: `Start a huddle: experts join this chat and work on its documents, at a cost in tokens. hats is a list of expert ids: ${hatIds}. The user approves before anything starts. first_take lists the experts that give a first take at once; leave out those that only work once a document exists (an editor, a reviewer of a draft): they stay on call until you call them with huddle_tell, once there is something to work on. Give it a short title; the user sees the title first and the goal as the full brief.`,
        schema: z.object({ title: z.string().optional().describe('A short title for the huddle, 3 to 8 words, sentence case, no trailing period'), goal: z.string().describe('What the huddle must settle or produce'), hats: z.array(z.string()).min(1).describe(`Expert ids: ${hatIds}`), first_take: z.array(z.string()).optional().describe('Ids from hats that give a first take now; the others are on call. Default: all.') })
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
        return 'The huddle is wrapping up. Members will report, the huddle will close, and then you will be asked to summarize it for the user in this chat.'
      }),
      {
        name: 'huddle_end',
        description: 'End the huddle once its goal is met and every expert has weighed in (it is refused before). Members wrap up first and the huddle closes; you then summarize it for the user in this chat, from what each expert reported.',
        schema: z.object({})
      }
    )
  ]
}
