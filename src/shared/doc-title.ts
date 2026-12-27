/**
 * A Markdown document's title is its first line, a level one heading. The document is stored as one text; the editor holds the title
 * and the body apart, so these take it apart and put it back.
 */

import { decodeString } from 'micromark-util-decode-string';

/** Turns HTML character references into the characters they stand for, as Markdown does: "&amp;" is "&". */
export const decodeReferences = (text: string) => text.replace(/&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,30});/gi, (reference) => decodeString(reference));

/** Stands for the backslash of an escape while formatting marks are taken out, so that escaped marks stay. */
const ESCAPED = '\uE000';

/** A heading's text as a plain name: without formatting marks, links or the escapes Markdown adds, and on one line. */
export const toPlainTitle = (heading: string) =>
  heading
    .replace(/\\([!-/:-@[-`{-~])/g, (_, character: string) => `${ESCAPED}${character.charCodeAt(0)};`)
    .replace(/\s*<br\s*\/?>\s*/gi, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|~~|`)(.+?)\1/g, '$2')
    .replace(/(?<![\w*_])([*_]{1,2})(?!\s)(.+?)(?<!\s)\1(?![\w*_])/g, '$2')
    // Escaped marks are still set aside here, so an escaped "&" keeps its reference as written.
    .replace(/&[#a-z\d]+;/gi, decodeReferences)
    .replace(new RegExp(`${ESCAPED}(\\d+);`, 'g'), (_, code: string) => String.fromCharCode(Number(code)))
    .trim();

/** Plain words as they are written in a heading, so that toPlainTitle gives them back. */
const escapeTitle = (title: string) => title.replace(/[\\`*_[\]<~]|&(?=#?[a-z\d]+;)/gi, '\\$&').replace(/(^|[ \t])(#+)$/, '$1\\$2');

/** A first line that is a level one heading, with words or without. */
const TITLE_LINE = /^#(?=[ \t\r\n]|$)[^\n]*/;

export interface Title {
  /** The plain words. Null when the document has no title line, empty when it has one with nothing on it. */
  text: string | null;
  /** The line as it was written, kept while the words stay the same so that its formatting does too. */
  line: string | null;
}

export const NO_TITLE: Title = { text: null, line: null };

export function splitTitle(markdown: string): { title: Title; body: string } {
  const content = markdown.replace(/^(?:[ \t]*\r?\n)+/, '');
  const line = content.match(TITLE_LINE)?.[0];
  if (line === undefined) {
    return { title: NO_TITLE, body: markdown };
  }

  const words = line.slice(1).replace(/(^|[ \t])#+[ \t\r]*$/, '');

  return { title: { text: toPlainTitle(words), line: line.trimEnd() }, body: content.slice(line.length).replace(/^(?:[ \t]*\r?\n)+/, '') };
}

/** The title line to write, or null for none. */
function titleLine({ text, line }: Title, body: string) {
  if (text === null) {
    // A body that opens with a level one heading would be taken for the title: an empty one goes before it.
    return TITLE_LINE.test(body) ? '#' : null;
  }

  if (line !== null && splitTitle(line).title.text === text) {
    return line;
  }

  return text.trim() ? `# ${escapeTitle(text.trim())}` : '#';
}

/** The document under a new name: its title line says so, and one is added if it had none. */
export function retitle(markdown: string, name: string): string {
  const { title, body } = splitTitle(markdown);

  return joinTitle({ ...title, text: name }, body);
}

export function joinTitle(title: Title, body: string): string {
  const line = titleLine(title, body);
  if (line === null) {
    return body;
  }

  return body.trim() ? `${line}\n\n${body}` : `${line}\n`;
}
