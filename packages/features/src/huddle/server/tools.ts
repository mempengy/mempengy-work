import { tool } from 'langchain';
import { z } from 'zod';
import type { HuddleService } from './service';
import { PRESET_HATS, SHORT_LIMIT } from '@mempengy/shared/features/huddle/common/hats';
import { FIELD_IDS, type FieldId } from '@mempengy/shared/feature-api/shared';
import { safe, SILENT_MARKER, threadOf } from '@mempengy/feature-api/main';
import { REPLY_IF_MISSED } from './prompts';

const hatIds = PRESET_HATS.map((hat) => hat.id).join(', ');

/** The tools a member talks to the floor and to the other members with. */
function floorTools(service: HuddleService) {
  return [
    tool(
      safe<{ text: string; mentions?: string[] }>(({ text, mentions }, cfg) => {
        const message = service.post(threadOf(cfg), text, mentions ?? []);

        const left = message.notWoken.length
          ? ` ${message.notWoken.join(', ')} not woken: this exchange has gone too deep, so the facilitator decides what follows.`
          : '';

        return `Posted to the floor (message ${message.id}).${left}`;
      }),
      {
        name: 'huddle_post',
        description:
          'A short message to the Huddle session chat: one or two sentences, strictly. The facilitator reads it. A member named with @ in the text, or listed in mentions, is woken to read it too, so name only one who needs to act. Use it for a mention, a status, a quick acknowledgement ("Let me look into that") when you were asked something that needs work, or a link to a document ([[doc:<id>|<title>]]) where your findings are written. Never put findings, analysis, lists or drafts in a post: they go in a document, and comments or clarifications about a passage go on the document with the artifact_comment_add tool.',
        schema: z.object({ text: z.string(), mentions: z.array(z.string()).optional().describe('Names of members who should read it too') })
      }
    ),
    tool(
      safe<{ member: string; question: string; artifact_id?: number; quote?: string }>(async ({ member, question, artifact_id, quote }, cfg) => {
        const message = await service.ask(threadOf(cfg), member, question, { artifactId: artifact_id, quote });

        return `Asked ${member} (thread ${message.id}). The answer comes to you as a [Huddle] message.`;
      }),
      {
        name: 'huddle_ask',
        description:
          'Ask one member a short question (a sentence or two) in a thread of its own. When the question is about a passage of a document, always give artifact_id and the exact quote: the question is then left as a comment on that passage, where the answer will be too.',
        schema: z.object({
          member: z.string().describe('The member name, as the Huddle session lists it'),
          question: z.string(),
          artifact_id: z.number().optional(),
          quote: z.string().optional().describe('The exact passage the question is about')
        })
      }
    ),
    tool(
      safe<{ thread_id: number; text: string }>(({ thread_id, text }, cfg) => {
        service.reply(threadOf(cfg), thread_id, text);

        return `Replied in thread ${thread_id}.`;
      }),
      {
        name: 'huddle_reply',
        description:
          'Answer a question from another member in its thread, in a sentence or two. When the answer needs work, reply at once with a one-line acknowledgement, then reply again with the result. If the question was about a passage, the answer is also left on its comment. Put anything long in a document and link it. A thread has a limit of messages; when it is full, say so to the facilitator with the huddle_post tool.',
        schema: z.object({ thread_id: z.number().describe('The thread id from the [Huddle] message'), text: z.string() })
      }
    ),
    tool(
      safe<{ note: string; status?: 'done' | 'blocked'; assumptions?: string[] }>(({ note, status, assumptions }, cfg) => {
        service.done(threadOf(cfg), note, status ?? 'done', assumptions);

        return 'Reported to the facilitator.';
      }),
      {
        name: 'huddle_done',
        description:
          'Say your part is finished (or that you are blocked), with a one-line note. The note is not shown in the Huddle chat: post anything others need with the huddle_post tool first. Call it last.',
        schema: z.object({
          note: z.string(),
          status: z.enum(['done', 'blocked']).optional(),
          assumptions: z
            .array(z.string())
            .optional()
            .describe(
              "What you settled that was the user's to decide, one short sentence each. The final report asks the user to confirm it. Leave it out if there is nothing."
            )
        })
      }
    )
  ];
}

/** Asking the user, for the members and the facilitator alike. The answer comes later, as a [Huddle] message. */
function userTools(service: HuddleService) {
  return [
    tool(
      safe<{ question: string; header: string; options?: { label: string; description?: string }[]; recommendation: string; why: string }>(
        ({ options, ...asked }, cfg) => {
          const { id, others } = service.askUser(threadOf(cfg), { ...asked, options: options ?? [] });
          const alsoOpen = others.length ? ` Also waiting for the user: ${others.map(({ name, question }) => `${name}: ${question}`).join(' | ')}` : '';

          return `Asked the user (question ${id}). The chat shows it already, so do not post it. Go on with what does not depend on the answer, and do not wait or guess: when nothing else is left, end your turn. The answer comes to you as a [Huddle] message.${alsoOpen}`;
        }
      ),
      {
        name: 'huddle_ask_user',
        description:
          'During a Huddle session, ask the user to decide something that is theirs to decide: the goal or scope, money, dates or people, a legal or safety risk, a trade-off between their priorities, or a preference or fact only they know. The user sees a card with your name. You do not wait for the answer: it reaches you later as a [Huddle] message. You can have one question open at a time, so ask the one that matters most. Never ask what the goal, the documents or an earlier answer already says, or what your expertise can settle.',
        schema: z.object({
          question: z
            .string()
            .describe('One decision, in one or two sentences the user can understand without reading the documents, ending with a question mark'),
          header: z.string().describe('A very short label, like "Budget" or "Scope"'),
          options: z
            .array(z.object({ label: z.string().describe('The choice, a few words'), description: z.string().optional().describe('What choosing it means') }))
            .max(4)
            .optional()
            .describe('The choices, 2 to 4. Leave out for a fact the user must type. The user can always answer in their own words, so do not add "Other".'),
          recommendation: z.string().describe('What you advise and the main reason, in one short sentence'),
          why: z.string().describe('What depends on the answer, in one short sentence')
        })
      }
    ),
    tool(
      safe<{ question_id: number; quote: string }>(({ question_id, quote }, cfg) => {
        const { question } = service.userAnswered(threadOf(cfg), question_id, quote);

        return `Recorded the user's answer to "${question}".`;
      }),
      {
        name: 'huddle_user_answered',
        description:
          "Record that the user answered an open question in a chat message instead of on its card. The card then closes, and whoever asked is told. Only for the user's own words: quote them exactly. Never use it for your own view or an expert's.",
        schema: z.object({
          question_id: z.number().describe('The number of the open question'),
          quote: z.string().describe("The user's exact words that answer it")
        })
      }
    )
  ];
}

/** The facilitator's tools for proposing a huddle and steering its experts. */
function moderatorTools(service: HuddleService) {
  return [
    tool(
      safe<{ title: string; goal: string; experts: string[] }>(({ title, goal, experts }, cfg) => {
        service.suggest(threadOf(cfg), title, goal, experts);

        return 'Passed to the facilitator, who will propose the Huddle session; the user approves it before anything starts. Tell the user in one short line that you have asked for it. Do not describe the agenda again.';
      }),
      {
        name: 'huddle_suggest',
        description:
          'You cannot start a Huddle session yourself. When the user asks for one, or your answer needs other experts to work on the documents with you, ask the facilitator to propose it. Give a short title, the goal, and the experts to bring in by name (yourself included if you should join). The facilitator proposes it and the user approves it.',
        schema: z.object({
          title: z.string().describe('3 to 8 words'),
          goal: z.string().describe('What the Huddle session must settle or produce'),
          experts: z.array(z.string()).min(1).describe('Names of the experts to bring in')
        })
      }
    ),
    tool(
      safe<{ member: string; text: string; answer_in_chat: boolean; comment_id?: number }>(({ member, text, answer_in_chat, comment_id }, cfg) => {
        service.direct(threadOf(cfg), member, text, { isForChat: answer_in_chat, commentId: comment_id });
        if (comment_id !== undefined) {
          return `Sent to ${member}, who replies in comment thread #${comment_id}. ${REPLY_IF_MISSED} Then end your turn with ${SILENT_MARKER}.`;
        }

        return `Sent to ${member}. ${answer_in_chat ? 'Its answer reaches the chat on its own.' : 'It was told not to reply in the chat, so do not wait for a confirmation.'} ${REPLY_IF_MISSED} Then end your turn with ${SILENT_MARKER}.`;
      }),
      {
        name: 'huddle_tell',
        description:
          'Moderate: send a short private message to one expert of the running huddle, in your own words, to route a question to the right one, settle a disagreement or unblock it. The Huddle chat does not show it. Use it only when it adds value. Set answer_in_chat to say whether the expert answers in the chat.',
        schema: z.object({
          member: z.string().describe('The expert name, as the Huddle session lists it'),
          text: z.string().describe('One or two sentences'),
          answer_in_chat: z
            .boolean()
            .describe(
              'true: you pass on a question from the user, or need an answer from the expert. false: you give an instruction, and the expert does it without replying.'
            ),
          comment_id: z
            .number()
            .optional()
            .describe('A comment thread the expert should answer in. The expert then replies there, whatever answer_in_chat says.')
        })
      }
    )
  ];
}

function startTool(service: HuddleService) {
  return tool(
    safe<{ goal: string; hats: string[]; title?: string; first_take: string[] }>(async ({ goal, hats, title, first_take }, cfg) => {
      if (new Set(hats).size < 2) {
        throw new Error(
          'A Huddle session is for two or more experts to work out something together. One expert alone is not a Huddle session: the user can ask it directly with @, so answer from the chat or leave it to them.'
        );
      }

      const huddle = await service.start(threadOf(cfg), goal, hats, { title, firstTake: first_take });
      const late = service.onCallNames(threadOf(cfg));

      return `Huddle started: ${huddle.goal}. ${service.members(threadOf(cfg))}${late.length ? ` On call, waiting for you: ${late.join(', ')}. Call each with the huddle_tell tool once the documents they work on exist.` : ''} Do not answer the question yourself and say nothing about the Huddle session: the experts do the work and their messages appear in the chat. End your turn now with ${SILENT_MARKER} and no other tool call: their [Huddle] messages wake you.`;
    }),
    {
      name: 'huddle_start',
      description: `Start a Huddle session: two or more experts, five at most to begin with, join this chat and work on its documents together, at a cost in tokens; it is refused for a single expert, and it is not for a clarifying question about finished work. hats is a list of expert ids: ${hatIds}, or the id of an expert you hatched with the huddle_hatch tool. The user approves before anything starts. first_take is required: prioritize. List only the experts whose first take the goal needs right now, fewest first (usually one to three, in order of importance); every other expert stays on call, costs nothing until then, and you bring it in with the huddle_tell tool when its input is needed, for example an editor or a reviewer of a draft that does not exist yet, or a specialist whose question only arises once the first takes are in. Do not put everyone in first_take by default. Give it a short title; the user sees the title first and the goal as the full brief.`,
      schema: z.object({
        title: z.string().optional().describe('A short title for the Huddle session, 3 to 8 words, sentence case, no trailing period'),
        goal: z
          .string()
          .describe(
            'The full brief: what the Huddle session must settle or produce, what is in and out of scope, the fixed constraints, what the user already decided or answered, and any assumption you made. The experts see this and the documents, and nothing else from the chat.'
          ),
        hats: z.array(z.string()).min(1).describe(`Expert ids: ${hatIds}`),
        first_take: z
          .array(z.string())
          .min(1)
          .describe(
            'Ids from hats that must give a first take now, most important first; keep it to the few the goal needs. The others are on call until you call them.'
          )
      })
    }
  );
}

/** The facilitator's tools for changing who is in a huddle and ending it. */
function rosterTools(service: HuddleService) {
  return [
    tool(
      safe<{ hat: string }>(async ({ hat }, cfg) => {
        const member = await service.addMember(threadOf(cfg), hat);

        return `${member.name} joined the Huddle session.`;
      }),
      {
        name: 'huddle_add',
        description: `Add an expert to the running huddle. hat is an expert id: ${hatIds}, or one you hatched with the huddle_hatch tool (hatched experts of this chat can be added again at any time). The user approves first.`,
        schema: z.object({ hat: z.string() })
      }
    ),
    tool(
      safe<{ member: string }>(({ member }, cfg) => {
        service.remove(threadOf(cfg), member);

        return `${member} left the Huddle session.`;
      }),
      {
        name: 'huddle_remove',
        description: 'Remove a member from the Huddle session. Its run is stopped. The user approves first.',
        schema: z.object({ member: z.string() })
      }
    ),
    tool(
      safe((_input, cfg) => {
        service.endFor(threadOf(cfg));

        return `The Huddle session is wrapping up. End your turn now with ${SILENT_MARKER}, and do not wait: no sleep, no commands, no polling. Your turn ending is what lets the request to write the final report reach you once the members have reported; a run that goes on delays it. That request asks for a Docs artifact, with only a one-line pointer to it in this chat.`;
      }),
      {
        name: 'huddle_end',
        description:
          'End the Huddle session once its goal is met and every expert has weighed in (it is refused before). Members wrap up first and the Huddle session closes; you then write the final report as a Docs artifact from what each expert reported, and say only a one-line pointer to it in the chat.',
        schema: z.object({})
      }
    )
  ];
}

/**
 * The Huddle session tools. A member uses the first four to talk to the floor and to the other members; both sides ask the user with the
 * next two; the facilitator (the chat itself) uses the rest to start, change and end a huddle. Each one calls the Huddle session service, which does the checks and the delivery.
 */
export function huddleTools(service: HuddleService, options: { hatch?: boolean } = {}) {
  return [
    ...floorTools(service),
    ...userTools(service),
    ...moderatorTools(service),
    startTool(service),
    ...(options.hatch ? [hatchTool(service), expertsTool(service)] : []),
    ...rosterTools(service)
  ];
}

/**
 * Hatching: when no expert fits the problem, the facilitator defines one. It is kept in this chat only (until the user makes it
 * permanent), so it can join this Huddle session and later ones. Making it costs nothing: tokens are spent when it joins, which the user approves.
 */
function hatchTool(service: HuddleService) {
  return tool(
    safe<{ name: string; short?: string; prompt: string; color?: number; field?: FieldId }>(({ name, short, prompt, color, field }, cfg) => {
      const hat = service.hatch(threadOf(cfg), { name, short, prompt, color, field });

      return `Hatched ${hat.name} (id ${hat.id}). It is not in the Huddle session yet: put its id in both the hats and first_take arguments of the huddle_start tool so it gives its expert take at once (or add it with the huddle_add tool to a running Huddle session). It stays in this chat, so you can bring it in again later.`;
    }),
    {
      name: 'huddle_hatch',
      description: `Define a new expert for this chat when none of the existing ones (${hatIds}) fits the problem. Give it one narrow area of expertise and a prompt that says what it looks for, how it works and what it never does, in the second person ("You are the ..."). Hatch one expert per specialty the problem needs, and only those: each costs tokens once it joins. Check the huddle_experts tool first and reuse a fitting one. It does not join until you start or add it, and the user approves that. An expert you hatch for a Huddle session must go into both the hats and first_take arguments of the huddle_start tool: a hatched expert left on call, or left out, wastes the hatch.`,
      schema: z.object({
        name: z.string().describe('A short role name, at most 40 characters, such as "Security Reviewer". It must be unique.'),
        short: z.string().optional().describe(`One line on what it does, ideally under 80 characters and never over ${SHORT_LIMIT}`),
        prompt: z.string().describe("The expert's instructions: its role, what it checks, how it reports"),
        color: z.number().int().min(2).max(8).optional().describe('Optional colour, 2 to 8; one is picked if left out'),
        field: z
          .enum(FIELD_IDS)
          .optional()
          // A made-up value must not block the hatch: the field is then read from the name.
          .catch(undefined)
          .describe("The field closest to its job. It decides how the expert's avatar is dressed. Use general if none fits.")
      })
    }
  );
}

/** Lists what can join: the presets and the experts already hatched in this chat, so a new one is hatched only when none fits. */
function expertsTool(service: HuddleService) {
  return tool(
    safe((_input, cfg) => service.expertLines(threadOf(cfg))),
    {
      name: 'huddle_experts',
      description:
        'List the experts you can put in a Huddle session: the presets and the ones hatched earlier in this chat, with their ids. Look before you hatch, and reuse a hatched expert that fits instead of making a near copy.',
      schema: z.object({})
    }
  );
}
