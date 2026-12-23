// The rules of a comment thread, for both sides of the app: who is asked and whose answer is awaited. A comment that
// names nobody asks nobody.
import { mentionedMembers } from './huddle/mentions';

export { applyMention, mentionQuery } from './huddle/mentions';

/** The names, out of `names`, that the text mentions with @. */
export const mentionedNames = (text: string, names: string[]): string[] =>
  mentionedMembers(
    text,
    names.map((name) => ({ name }))
  ).map((mentioned) => mentioned.name);

/** The text in pieces, so that each mention of one of `names` can be shown as one. */
export function splitMentions(text: string, names: string[]): { text: string; isMention: boolean }[] {
  if (!names.length) {
    return [{ text, isMention: false }];
  }

  const escaped = [...names].sort((left, right) => right.length - left.length).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pieces = text.split(new RegExp(`((?<![\\w-])@(?:${escaped.join('|')})(?![\\w-]))`, 'gi'));

  // A split on a captured group puts the mentions at the odd places.
  return pieces.map((piece, i) => ({ text: piece, isMention: i % 2 === 1 })).filter((piece) => piece.text);
}

/** Markdown with each mention of one of `names` written as a link to `#mention:Name`, which is drawn as a mention. */
export const linkMentions = (text: string, names: string[]): string =>
  splitMentions(text, names)
    .map((piece) => (piece.isMention ? `[${piece.text}](#mention:${encodeURIComponent(piece.text.slice(1))})` : piece.text))
    .join('');

export interface ThreadEntry {
  id: number;
  isUser: boolean;
  authorName: string;
  body: string;
}

/** For each entry of a thread, those it asked who have not written since. Only their latest request counts. */
export function unanswered(entries: ThreadEntry[], names: string[]): Map<number, string[]> {
  const asked = new Map<string, number>();
  for (const entry of entries) {
    if (entry.isUser) {
      for (const name of mentionedNames(entry.body, names)) {
        asked.set(name, entry.id);
      }
    } else {
      asked.delete(names.find((name) => name.toLowerCase() === entry.authorName.toLowerCase()) ?? '');
    }
  }

  const waiting = new Map<number, string[]>();
  for (const [name, entryId] of asked) {
    waiting.set(entryId, [...(waiting.get(entryId) ?? []), name]);
  }

  return waiting;
}
