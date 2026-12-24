// The message that asks an agent to deal with a comment. It is written and recognised here and nowhere else.
import { copy } from '../themes/active';
import { pinLine } from './pin-words';
import type { SlidePin } from './slide-pin';

export function askMessage({ id, quote, body, pin }: { id: number; quote?: string; body: string; pin?: SlidePin | null }): string {
  const pinned = pin ? pinLine(pin) : '';
  const focus = pinned && pin?.at && !pin.lost ? copy.editor.comments.pin.askFocus : '';

  return `${copy.editor.comments.askHead(id)}${copy.editor.comments.askRest(quote?.slice(0, 200) ?? '', body, pinned, focus)}`;
}

/** The thread a message asks about, or null when it is not such a message. */
export function askedComment(message: string): number | null {
  const prefix = copy.editor.comments.askHead(0).slice(0, -1);
  const id = message.startsWith(prefix) ? Number.parseInt(message.slice(prefix.length), 10) : Number.NaN;

  return Number.isNaN(id) ? null : id;
}

/** Whether this message is the one asking about the thread `id`. */
export function isAskFor(message: string, id: number): boolean {
  const head = copy.editor.comments.askHead(id);

  return message.startsWith(head) && !/\d/.test(message.charAt(head.length));
}

/** Tells one who is asked who else was, so that they do not all make the same change. */
export const withAlsoAsked = (message: string, others: string[]): string =>
  others.length ? `${message}\n${copy.editor.comments.alsoAsked(others.join(', '))}` : message;
