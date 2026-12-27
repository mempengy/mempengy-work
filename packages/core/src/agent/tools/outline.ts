/**
 * A cheap outline of code: the lines that declare something (classes, functions, methods, types), found with one text search, so the
 * model sees a big file's or a folder's shape without reading the bodies. Matched by pattern, not parsed: it can miss an odd
 * declaration or include an odd line, which is fine for deciding what to read next.
 */

/** One alternative per language family, in ripgrep's (Rust) regex syntax: no look-around. */
const DECLARATIONS = [
  // TypeScript and JavaScript: functions, classes, types, top-level arrow functions.
  String.raw`^\s*(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum|namespace)\s+[A-Za-z_$][\w$]*`,
  String.raw`^(?:export\s+)?(?:const|let)\s+[A-Za-z_$][\w$]*\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>`,
  // Methods in classes (TypeScript, JavaScript, Java, C#): an indented name, its parameters and an opening brace.
  String.raw`^\s+(?:(?:public|private|protected|static|readonly|async|override|abstract|final|synchronized|get|set)\s+)*(?:[\w<>\[\],.? ]+\s+)?[A-Za-z_$][\w$]*\s*(?:<[^>]*>)?\([^)]*\)\s*(?::\s*[^={;]+)?(?:throws\s+[\w., ]+)?\{\s*$`,
  // Python and Ruby.
  String.raw`^\s*(?:async\s+)?(?:def|class|module)\s+\w+`,
  // Go.
  String.raw`^(?:func|type)\s+`,
  // Rust.
  String.raw`^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:fn|struct|enum|trait|impl|mod)\b`,
  // Java, Kotlin, C#, Scala, Swift.
  String.raw`^\s*(?:(?:public|private|protected|internal|static|final|abstract|sealed|open|override|data|suspend|partial)\s+)*(?:class|interface|enum|record|object|fun|trait|struct|protocol|extension|func)\s+\w+`
];

export const OUTLINE_PATTERN = DECLARATIONS.map((alternative) => `(?:${alternative})`).join('|');

/** Lines the method pattern takes for a declaration but that are control flow or a call. */
const NOT_DECLARATION = /^\s*(?:\}\s*)?(?:if|else|for|foreach|while|switch|catch|return|do|try|with|elif|except|when|match|new|await|throw|yield|case)\b/;

const MAX_LINE = 160;
const MAX_INDENT = 12;

/** One `path:line:text` line of search output, or null for a separator or anything else. */
function parseHit(line: string): { path: string; lineNumber: number; text: string } | null {
  const match = /^(.+?):(\d+):(.*)$/.exec(line);

  return match ? { path: match[1], lineNumber: Number(match[2]), text: match[3] } : null;
}

/** How one declaration is shown: its indentation kept (within reason), the opening brace dropped, long lines clipped. */
function shownDeclaration(text: string): string {
  const indent = /^\s*/.exec(text)?.[0].replace(/\t/g, '  ') ?? '';
  const body = text
    .trim()
    .replace(/\s*\{\s*$/, '')
    .replace(/\s*:\s*$/, ':');
  const clipped = body.length > MAX_LINE ? `${body.slice(0, MAX_LINE - 1)}…` : body;

  return `${indent.slice(0, MAX_INDENT)}${clipped}`;
}

/** The search output as an outline: each file's path once, then its declarations with their line numbers. */
export function formatOutline(searchText: string): { text: string; declarations: number } {
  const out: string[] = [];
  let currentPath = '';
  let declarations = 0;
  for (const line of searchText.split('\n')) {
    const hit = parseHit(line);
    if (!hit || NOT_DECLARATION.test(hit.text)) {
      continue;
    }

    if (hit.path !== currentPath) {
      out.push(`${out.length ? '\n' : ''}${hit.path}`);
      currentPath = hit.path;
    }

    out.push(`${String(hit.lineNumber).padStart(6)}  ${shownDeclaration(hit.text)}`);
    declarations++;
  }

  return { text: out.join('\n'), declarations };
}
