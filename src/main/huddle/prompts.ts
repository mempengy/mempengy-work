import type { Actor } from '../../shared/actor';
import type { MessageRow } from './store';

/** Added after what the Huddle session sends the facilitator: it moderates, so most of the time the right answer is no text. */
export const MODERATOR_HINT =
  '[Huddle] You are the moderator. Speak only when you add new information or a decision. Never send status updates, "waiting" or "standing by" messages, acknowledgements, recaps or praise. If nothing needs saying, end your turn with no text at all.';

/** What the Huddle session says to a member or the facilitator in its own voice. */
export const WRAP_UP = '[Huddle] Wrapping up. Finish the edit you are making, then call huddle_done with a one-line note. Start nothing new.';
/**
 * The user's follow-up to an expert after its Huddle session closed. It is a question, not a task: one short answer, and the documents
 * stay as they are unless the user asks for a change.
 */
export function consultRequest(userName: string, body: string): string {
  return `[Huddle] The Huddle session is over and you are answering a follow-up on your own. ${userName} says to you:\n${body}\nAnswer with one short huddle_post. This is a question, not a task: read the documents if you need to, but do not edit them, add comments or call huddle_done. If your answer shows a document should change, name the changes in a line or two and say they can ask you to apply them. If the user asks for a Huddle session, or the answer needs other experts, you cannot start one yourself: call huddle_suggest so the facilitator proposes it, and tell the user in one line.`;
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
    'Write the summary as a Docs artifact: read the Huddle session\'s documents and comments with artifact_list, artifact_read and artifact_comments, then make the report with artifact_create (a new title, for example the Huddle session\'s goal in a few words, followed by "final report"). Give it three headings: Decided, Still open (each disagreement, with who holds which view and why), Next. Add a short section per expert only if it holds something the headings do not, and link the documents the experts wrote with [[doc:<id>|<title>]]. Then reply in the chat with one short sentence and the link to the report as [[doc:<id>|<title>]] on its own line. Do not restate the report in the chat, and use no tools beyond those named here.'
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
  // Named when they gave a nickname; "You says to you" would read wrong, so without one it stays "The user".
  if (message.from === 'user') {
    return `[Huddle] ${name === 'You' ? 'The user' : name} says to you:\n${message.body}\nAnswer them yourself with huddle_post: the facilitator is not part of this exchange. If it needs work, say so at once in one line, then do it and post the short result.`;
  }

  if (message.rootId !== null) {
    return `[Huddle] ${name} replied in thread ${message.rootId}:\n${message.body}`;
  }

  if (message.to !== null) {
    return `[Huddle] ${name} asks you in thread ${message.id}${message.quote ? ` about "${message.quote}"` : ''}:\n${message.body}\nIf the answer needs work, reply with huddle_reply at once in one line, then again with the result.`;
  }

  return `[Huddle] ${name} posted:\n${message.body}`;
}
