import type { Actor } from '../../shared/actor';
import type { MessageRow } from './store';

/** Added after what the Huddle session sends the facilitator: it moderates, so most of the time the right answer is no text. */
export const MODERATOR_HINT =
  '[Huddle] You are the moderator. Speak only when you add new information or a decision. Never send status updates, "waiting" or "standing by" messages, acknowledgements, recaps or praise. If nothing needs saying, end your turn with no text at all.';

/** What the Huddle session says to a member or the facilitator in its own voice. */
export const WRAP_UP = '[Huddle] Wrapping up. Finish the edit you are making, then call the huddle_done tool with a one-line note. Start nothing new.';
/** What the facilitator alone is told when a member finishes while others are still working. */
export function finishNotice(name: string, status: 'done' | 'blocked', note: string): string {
  const state = status === 'blocked' ? 'is blocked' : 'has finished';

  return `[Huddle] ${name} ${state} (not shown in the chat): ${note}`;
}

/**
 * The user's follow-up to an expert after its Huddle session closed. It is a question, not a task: one short answer, and the documents
 * stay as they are unless the user asks for a change.
 */
export function consultRequest(userName: string, body: string, recentChat?: string): string {
  const context = recentChat
    ? `\n\nRecent chat since you last spoke (for context — do not re-answer earlier questions):\n${recentChat}\n\n${userName} now says to you:`
    : ` ${userName} says to you:`;

  return `[Huddle] The Huddle session is over and you are answering a follow-up on your own.${context}\n${body}\nAnswer by calling the huddle_post tool once (keep it short): plain text replies are not shown in the chat. This is a question, not a task: read the documents if you need to, but do not edit them, add comments or call the huddle_done tool. If your answer shows a document should change, name the changes in a line or two and say they can ask you to apply them. If the user asks for a Huddle session, or the answer needs other experts, you cannot start one yourself: call the huddle_suggest tool so the facilitator proposes it, and tell the user in one line with the huddle_post tool.`;
}

/**
 * The user's comment to an expert outside a Huddle session. The answer belongs under the comment, where it was asked, so nothing goes to
 * the chat.
 */
export function commentRequest({ userName, personaName, commentId, body }: { userName: string; personaName: string; commentId: number; body: string }): string {
  return `[Huddle] ${userName} mentioned you in comment thread #${commentId} on a document:\n${body}\nRead the thread with the artifact_comments tool, then answer in it with the artifact_comment_reply tool, id ${commentId} (at most three sentences, with no preamble). Do not answer in the chat: do not call the huddle_post tool, and plain text replies are not shown. This is a question, not a task: read the documents if you need to, but do not edit them. If the comment asks for a change, say in your reply what you would change, and that ${userName} can ask ${personaName} to apply it.`;
}

/** Appends recent room context to a direct user message during a running huddle, when the expert missed other exchanges. */
export function sayWithContext(body: string, recentChat?: string): string {
  if (!recentChat) {
    return body;
  }

  return `${body}\n\nRecent chat since you last spoke (for context — do not re-answer earlier questions):\n${recentChat}`;
}

/** Note given to the facilitator when the user returns to the main chat after consulting experts. */
export function facilitatorCatchUpNote(userName: string, recentChat: string): string {
  return `[Huddle] Recent follow-up chat between ${userName} and experts since your last turn (for context — do not re-answer earlier questions):\n${recentChat}`;
}

/**
 * What the main chat is told once the Huddle session is closed: what each expert reported, and anything it had not yet read from the floor.
 * Its answer is an ordinary reply in the chat, outside the Huddle session.
 */
export function summaryRequest(reports: { name: string; status: string; note: string }[], unread: string[]): string {
  const lines = reports.map((report) => `- ${report.name}${report.status === 'blocked' ? ' (blocked)' : ''}: ${report.note || 'no closing note'}`);

  return [
    '[Huddle] The Huddle session has ended and the experts have left. The result goes to the user as a final report in a document, not in the chat.',
    unread.length ? `Messages from the floor you had not read yet:\n${unread.join('\n\n')}` : '',
    `What each expert reported at the end:\n${lines.join('\n') || '- nobody'}`,
    'Write the summary as a Docs artifact: read the Huddle session\'s documents and comments with the artifact_list, artifact_read and artifact_comments tools, then make the report with the artifact_create tool (a new title, for example the Huddle session\'s goal in a few words, followed by "final report"). Give it three headings: Decided, Still open (each disagreement, with who holds which view and why), Next. Add a short section per expert only if it holds something the headings do not, and link the documents the experts wrote with [[doc:<id>|<title>]]. Then reply in the chat with one short sentence and the link to the report as [[doc:<id>|<title>]] on its own line. Do not restate the report in the chat, and use no tools beyond those named here.'
  ]
    .filter(Boolean)
    .join('\n\n');
}

/**
 * How a waiting message reads to its recipient. Messages the Huddle session wrote itself already start with [Huddle] and are sent as they are;
 * a member's or the user's words get a line saying who said them.
 */
export function formatMessage(message: MessageRow, nameOf: (actor: Actor) => string): string {
  if (message.from === 'persona') {
    return message.body;
  }

  const name = nameOf(message.from as Actor);
  if (message.from === 'user') {
    return `[Huddle] ${name} says to you:\n${message.body}\nAnswer them yourself by calling the huddle_post tool (plain text replies are not shown in the chat): the facilitator is not part of this exchange. If it needs work, say so at once in one line, then do it and post the short result.`;
  }

  if (message.rootId !== null) {
    return `[Huddle] ${name} replied in thread ${message.rootId}:\n${message.body}`;
  }

  if (message.to !== null) {
    return `[Huddle] ${name} asks you in thread ${message.id}${message.quote ? ` about "${message.quote}"` : ''}:\n${message.body}\nIf the answer needs work, reply with the huddle_reply tool at once in one line, then again with the result.`;
  }

  return `[Huddle] ${name} posted:\n${message.body}`;
}

/** In a work chat the persona can call a Huddle session: experts join the chat, work on its documents and report back. */
export const HUDDLE_NOTE =
  ' For a question that is best settled by several views (a decision, a review, a draft that needs checking from more than one side), you can start a Huddle session with the huddle_start tool: pick the experts, state the goal, and the user approves before anything starts. Start a Huddle session only when the user would gain from it: it costs tokens. Never start one for a clarifying or follow-up question about finished work, or for a single expert: a question to one expert is answered by that expert alone.\n\nWhile a Huddle session runs you moderate it; you are not a participant. Messages from it arrive as [Huddle] lines, and the experts\' own messages are already in the chat for the user, so never repeat, rephrase or acknowledge them. Speak only when it adds value: to settle a disagreement between experts; to triage (the user writes without naming an expert, or names one whose expertise does not fit: send it to the right expert with the huddle_tell tool, and say nothing else: routing is silent, so never write "Routed X to Y" or any report of what you did); to unblock an expert; or to step in when the Huddle session drifts or stalls. Never narrate or report your own actions, before or after a tool call ("Routed...", "Waiting on...", "The Huddle session is underway", "Standing by", "I will pull their findings together"), and do not announce a Huddle session you just started. When you have nothing to add, end your turn with no text at all. Experts that only work on something that exists already (an editor, a reviewer of a draft) go on call: leave them out of the first_take argument, and call each with the huddle_tell tool when the documents are ready. Once you have started a Huddle session, the experts answer, not you: do not answer the question yourself, and end your turn with no text until their messages arrive. Call the huddle_end tool only when the goal is met and every expert has weighed in; you then end your turn at once, with no text and no waiting (never sleep or run a command to wait): the request to write the final report reaches you when the experts have reported, and you then write it as a Docs artifact (not in the chat) from what each expert reported, and say only one short line with its link in the chat. For one document that several experts write together, first make it with an outline using the artifact_create tool, then say in the goal who writes which section.';

/** Added to the facilitator's prompt when it may hatch experts (the Hatch setting is on). */
export const HATCH_NOTE =
  '\n\nExperts. A Huddle session is only as good as the expertise in it. Before you call the huddle_start tool, decide what knowledge the problem needs (a clinical, technical, regulatory, financial or industry specialty, for example) and hatch one expert per specialty with the huddle_hatch tool, each with one narrow area and a concrete prompt. Call the huddle_experts tool first and reuse a hatched expert that already fits instead of making a near copy. Hatching needs no approval and costs nothing until the expert joins. Rules for the Huddle session you then start: (1) every domain expert you hatched or reused for this problem must be in the hats argument of the huddle_start tool; (2) every one of them must also be in the first_take argument, because they are the reason for the Huddle session and their expert take is what the user needs; never leave a domain expert on call, and never hatch one you do not then bring in; (3) a Huddle session has at most 5 experts, so fill the places with the domain experts first and add a preset (critic, legal, researcher and so on) only if a place is left and it adds a different view; (4) put the most important experts first in the first_take argument. Do not hatch an expert you will not use, and do not start a Huddle session made only of presets when the problem has a domain.';

/** Added to each message while Huddle mode is on and no huddle is running: the user wants experts on this request. */
export const HUDDLE_MODE_NOTE =
  "[Mempengy] Huddle mode is on for this chat. This is the user's instruction, and it overrides any rule that says to start a Huddle session only when it helps: your first action on this request is to call the huddle_start tool (pick the experts that fit, state the goal). The one exception: if you have the huddle_hatch tool, first work out the domain expertise this problem needs and hatch an expert for each (hatching needs no approval and costs nothing), then call the huddle_start tool with their ids in both the hats and first_take arguments, so each domain expert gives an expert take at once. Do this however simple the request is. Do not answer it yourself first and do not decide that no huddle is needed. The user approves before anything starts.";
