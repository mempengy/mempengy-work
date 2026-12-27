import { splitQuotes } from './quotes';

const MAX = 48;

/** The title a thread gets from its first message, until a better one is written. Empty if the message gives nothing to go by. */
export function provisionalTitle(text: string, attachmentName?: string): string {
  return (splitQuotes(text).question.replace(/\s+/g, ' ').trim() || attachmentName?.trim() || '').slice(0, MAX).trim();
}

/** Tidy a model's answer into a sidebar title: one line, no quotes, markdown or closing punctuation. Null if nothing usable is left. */
export function cleanTitle(raw: string): string | null {
  let title = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!title) {
    return null;
  }

  title = title
    .replace(/^(title|conversation title)\s*[:\-–]\s*/i, '')
    .replace(/^[#>*_\s"'“”‘’`]+/, '')
    .replace(/[.!?:;,*_\s"'“”‘’`]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (title.length < 2) {
    return null;
  }

  return title.length > 60 ? `${title.slice(0, 57).trimEnd()}…` : title;
}

/** What the model is asked, to name a conversation from its first message. */
export const titlePrompt = (user: string) =>
  `Write a title for this conversation based on the user's first message: 3 to 6 words, plain text, no quotes, no trailing punctuation. Reply with the title only.\n\nUser: ${user.slice(0, 600)}`;
