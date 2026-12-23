// The message that asks an agent to deal with a comment. It is written and recognised here and nowhere else.
import { copy } from '../themes/active';

export function askMessage({ id, quote, body }: { id: number; quote?: string; body: string }): string {
  return `${copy.editor.comments.askHead(id)}${copy.editor.comments.askRest(quote?.slice(0, 200) ?? '', body)}`;
}

/** Whether this message is the one asking about the thread `id`. */
export function isAskFor(message: string, id: number): boolean {
  const head = copy.editor.comments.askHead(id);

  return message.startsWith(head) && !/\d/.test(message.charAt(head.length));
}

/** Tells one who is asked who else was, so that they do not all make the same change. */
export const withAlsoAsked = (message: string, others: string[]): string =>
  others.length ? `${message}\n${copy.editor.comments.alsoAsked(others.join(', '))}` : message;
