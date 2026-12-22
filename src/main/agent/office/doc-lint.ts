import type mermaidLibrary from 'mermaid';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import type { ArtifactKind } from '../../../shared/ipc';
import { PENDING } from '../../../shared/outline';
import { errorMessage } from '../../../shared/errors';

export type LintLevel = 'error' | 'warning' | 'note';

export interface LintFinding {
  level: LintLevel;
  /** 1-based line in the document. */
  line: number;
  /** The heading the line is under, if any. */
  section?: string;
  message: string;
}

/** The artifacts a document may link to. */
export type LinkTarget = { id: number; kind: ArtifactKind };

interface Node {
  type: string;
  value?: string;
  lang?: string | null;
  children?: Node[];
  position?: { start: { line: number; offset?: number }; end: { line: number; offset?: number } };
}

const MARKER = /\[\[(doc|flow|a2ui|html|office):\s*([^\]|]*?)\s*(?:\|[^\]]*)?\]\]/g;
const MAX_DETAIL = 6;

const parser = unified().use(remarkParse).use(remarkGfm);

let mermaidMod: Promise<typeof mermaidLibrary> | null = null;
const loadMermaid = () => (mermaidMod ??= import('mermaid').then((m) => m.default));

/** Why a diagram does not parse, or null. Only the parser runs, so nothing is drawn and no browser is needed. */
async function mermaidError(code: string): Promise<string | null> {
  const mermaid = await loadMermaid();
  try {
    await mermaid.parse(code);

    return null;
  } catch (e) {
    // A crash inside mermaid (something it wants from a browser) says nothing about the diagram.
    if (e instanceof TypeError || e instanceof ReferenceError) {
      return null;
    }

    return errorMessage(e).split('\n').slice(0, MAX_DETAIL).join('\n');
  }
}

const textOf = (n: Node): string => n.value ?? (n.type === 'break' ? '\n' : (n.children ?? []).map(textOf).join(''));

/** Whether a fenced block ends with its own closing fence. Indented code blocks have no fence and always pass. */
function isClosed(source: string): boolean {
  const open = source.match(/^(`{3,}|~{3,})/)?.[1];
  if (!open) {
    return true;
  }

  const lines = source.trimEnd().split('\n');
  if (lines.length < 2) {
    return false;
  }

  const last = lines[lines.length - 1].replace(/^[\s>]*/, '').trimEnd();

  return last.length >= open.length && [...last].every((c) => c === open[0]);
}

/** Faulty syntax in a Markdown document, as the editor would read it. */
export async function lintDoc(markdown: string, artifacts: LinkTarget[] = []): Promise<LintFinding[]> {
  const found: LintFinding[] = [];
  const diagrams: { code: string; line: number; section?: string }[] = [];
  let section: string | undefined;
  const add = (level: LintLevel, line: number, message: string) => found.push({ level, line, section, message });

  const checkCode = (n: Node, line: number) => {
    const source = markdown.slice(n.position?.start.offset ?? 0, n.position?.end.offset ?? 0);
    const lang = (n.lang ?? '').toLowerCase();
    if (!isClosed(source)) {
      add('error', line, 'Code fence is never closed, so everything after it shows as code. Add the closing fence.');
    }

    if (lang === 'mermaid') {
      if (!n.value?.trim()) {
        add('warning', line, 'Empty mermaid block.');
      } else {
        diagrams.push({ code: n.value, line, section });
      }
    } else if (lang === 'mmd') {
      add('warning', line, 'A ```mmd block shows as code. Use ```mermaid to draw it.');
    } else if (lang === 'a2ui') {
      add('warning', line, 'Inline ```a2ui blocks are not rendered. Create the visual with a2ui_create and put [[a2ui:<id>|<title>]] on its own line.');
    }
  };

  const checkText = (text: string, line: number) => {
    for (const m of text.matchAll(MARKER)) {
      const [marker, kind, raw] = m;
      const target = artifacts.find((a) => a.id === Number(raw));
      if (!target) {
        add('error', line, `${marker} links to an artifact that does not exist in this chat. Use an id from artifact_list.`);
      } else if (target.kind !== kind) {
        add('error', line, `${marker} links to #${target.id}, which is a ${target.kind} artifact, not ${kind}. Use [[${target.kind}:${target.id}]].`);
      }
    }

    const pending = text.match(PENDING);
    if (pending) {
      add('note', line, `Section is still pending: ${pending[1]}`);
    }
  };

  const walk = (n: Node) => {
    const line = n.position?.start.line ?? 1;
    if (n.type === 'heading') {
      section = textOf(n).trim();
    }

    if (n.type === 'code') {
      return checkCode(n, line);
    }

    if (n.type === 'paragraph' || n.type === 'heading' || n.type === 'tableCell') {
      // Inline code is left out: a marker quoted there is an example, not a link.
      const text = (n.children ?? [])
        .filter((c) => c.type !== 'inlineCode')
        .map(textOf)
        .join('');

      return checkText(text, line);
    }

    if (n.type === 'table') {
      const [head, ...rows] = n.children ?? [];
      const width = head?.children?.length ?? 0;
      for (const row of rows) {
        const cells = row.children?.length ?? 0;
        if (cells > width) {
          add(
            'warning',
            row.position?.start.line ?? line,
            `Table row has ${cells} cells but the header has ${width}, so the extra cells are dropped. Escape a literal | as \\|.`
          );
        }
      }
    }

    for (const c of n.children ?? []) {
      walk(c);
    }
  };

  walk(parser.parse(markdown) as unknown as Node);

  for (const d of diagrams) {
    const error = await mermaidError(d.code);
    if (error) {
      found.push({
        level: 'error',
        line: d.line,
        section: d.section,
        message: `Mermaid diagram does not parse (line numbers below count from the line after the fence):\n${error}`
      });
    }
  }

  return found.sort((a, b) => a.line - b.line);
}

const MAX_SHOWN = 20;

export function formatFindings(findings: LintFinding[]): string {
  const shown = findings
    .slice(0, MAX_SHOWN)
    .map((f) => `- ${f.level}, line ${f.line}${f.section ? ` (under "${f.section}")` : ''}: ${f.message.replace(/\n/g, '\n  ')}`);
  if (findings.length > MAX_SHOWN) {
    shown.push(`- and ${findings.length - MAX_SHOWN} more`);
  }

  return shown.join('\n');
}
