import type mermaidLibrary from 'mermaid';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import type { ArtifactKind } from '@mempengy/shared/ipc';
import { isArtifactKind } from '@mempengy/shared/artifact-kinds';
import { PENDING } from '@mempengy/shared/outline';
import { errorMessage } from '@mempengy/shared/errors';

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

const MARKER = /\[\[([a-z][a-z0-9]*):\s*([^\]|]*?)\s*(?:\|[^\]]*)?\]\]/g;
const MAX_DETAIL = 6;

const parser = unified().use(remarkParse).use(remarkGfm);

// oxlint-disable-next-line user-scopes/no-module-state -- a library, loaded once.
let mermaidMod: Promise<typeof mermaidLibrary> | null = null;
const loadMermaid = () => (mermaidMod ??= import('mermaid').then((module) => module.default));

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

const textOf = (node: Node): string => node.value ?? (node.type === 'break' ? '\n' : (node.children ?? []).map(textOf).join(''));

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

  return last.length >= open.length && [...last].every((character) => character === open[0]);
}

type Diagram = { code: string; line: number; section?: string };

/** Reads a parsed document from top to bottom, collecting what is wrong and the diagrams still to be tried. */
class DocCheck {
  readonly found: LintFinding[] = [];
  readonly diagrams: Diagram[] = [];
  private section: string | undefined;

  constructor(
    private readonly markdown: string,
    private readonly artifacts: LinkTarget[]
  ) {}

  private add(level: LintLevel, line: number, message: string) {
    this.found.push({ level, line, section: this.section, message });
  }

  walk(node: Node): void {
    const line = node.position?.start.line ?? 1;
    if (node.type === 'heading') {
      this.section = textOf(node).trim();
    }

    if (node.type === 'code') {
      return this.checkCode(node, line);
    }

    if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'tableCell') {
      // Inline code is left out: a marker quoted there is an example, not a link.
      const text = (node.children ?? [])
        .filter((child) => child.type !== 'inlineCode')
        .map(textOf)
        .join('');

      return this.checkText(text, line);
    }

    if (node.type === 'table') {
      this.checkTable(node, line);
    }

    for (const child of node.children ?? []) {
      this.walk(child);
    }
  }

  private checkCode(node: Node, line: number) {
    const source = this.markdown.slice(node.position?.start.offset ?? 0, node.position?.end.offset ?? 0);
    const lang = (node.lang ?? '').toLowerCase();
    if (!isClosed(source)) {
      this.add('error', line, 'Code fence is never closed, so everything after it shows as code. Add the closing fence.');
    }

    if (lang === 'mermaid') {
      this.checkDiagram(node.value, line);
    } else if (lang === 'mmd') {
      this.add('warning', line, 'A ```mmd block shows as code. Use ```mermaid to draw it.');
    } else if (isArtifactKind(lang) && lang !== 'doc') {
      this.add(
        'warning',
        line,
        `Inline \`\`\`${lang} blocks are not rendered. Create it with ${lang}_create and put [[${lang}:<id>|<title>]] on its own line.`
      );
    }
  }

  private checkDiagram(code: string | undefined, line: number) {
    if (!code?.trim()) {
      this.add('warning', line, 'Empty mermaid block.');
    } else {
      this.diagrams.push({ code, line, section: this.section });
    }
  }

  private checkText(text: string, line: number) {
    for (const match of text.matchAll(MARKER)) {
      const [marker, kind, raw] = match;
      if (!isArtifactKind(kind)) {
        continue;
      }

      const target = this.artifacts.find((artifact) => artifact.id === Number(raw));
      if (!target) {
        this.add('error', line, `${marker} links to an artifact that does not exist in this chat. Use an id from artifact_list.`);
      } else if (target.kind !== kind) {
        this.add('error', line, `${marker} links to #${target.id}, which is a ${target.kind} artifact, not ${kind}. Use [[${target.kind}:${target.id}]].`);
      }
    }

    const pending = text.match(PENDING);
    if (pending) {
      this.add('note', line, `Section is still pending: ${pending[1]}`);
    }
  }

  private checkTable(node: Node, line: number) {
    const [head, ...rows] = node.children ?? [];
    const width = head?.children?.length ?? 0;
    for (const row of rows) {
      const cells = row.children?.length ?? 0;
      if (cells > width) {
        this.add(
          'warning',
          row.position?.start.line ?? line,
          `Table row has ${cells} cells but the header has ${width}, so the extra cells are dropped. Escape a literal | as \\|.`
        );
      }
    }
  }
}

/** Faulty syntax in a Markdown document, as the editor would read it. */
export async function lintDoc(markdown: string, artifacts: LinkTarget[] = []): Promise<LintFinding[]> {
  const check = new DocCheck(markdown, artifacts);
  check.walk(parser.parse(markdown) as unknown as Node);
  const { found } = check;

  for (const diagram of check.diagrams) {
    const error = await mermaidError(diagram.code);
    if (error) {
      found.push({
        level: 'error',
        line: diagram.line,
        section: diagram.section,
        message: `Mermaid diagram does not parse (line numbers below count from the line after the fence):\n${error}`
      });
    }
  }

  return found.sort((first, second) => first.line - second.line);
}

const MAX_SHOWN = 20;

export function formatFindings(findings: LintFinding[]): string {
  const shown = findings
    .slice(0, MAX_SHOWN)
    .map(
      (finding) =>
        `- ${finding.level}, line ${finding.line}${finding.section ? ` (under "${finding.section}")` : ''}: ${finding.message.replace(/\n/g, '\n  ')}`
    );
  if (findings.length > MAX_SHOWN) {
    shown.push(`- and ${findings.length - MAX_SHOWN} more`);
  }

  return shown.join('\n');
}
