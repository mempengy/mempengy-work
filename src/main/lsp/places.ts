/** The shapes a language server answers in, and the places they are turned into. */

const KINDS = [
  '',
  'file',
  'module',
  'namespace',
  'package',
  'class',
  'method',
  'property',
  'field',
  'constructor',
  'enum',
  'interface',
  'function',
  'variable',
  'constant',
  'string',
  'number',
  'boolean',
  'array',
  'object',
  'key',
  'null',
  'enum member',
  'struct',
  'event',
  'operator',
  'type parameter'
];

export const kindName = (kind: number) => KINDS[kind] || 'symbol';

export interface Pos {
  line: number;
  character: number;
}
export interface Loc {
  uri: string;
  range: { start: Pos; end: Pos };
}
export interface DocSym {
  name: string;
  kind: number;
  range: { start: Pos };
  selectionRange?: { start: Pos };
  children?: DocSym[];
  location?: Loc;
}
export interface WsSym {
  name: string;
  kind: number;
  containerName?: string;
  location: Loc;
}

export interface Place {
  path: string;
  line: number;
  text: string;
  kind?: string;
  name?: string;
  container?: string;
}

/** Finds the position of `symbol` as a whole word: on `line` (1-based) when given, otherwise its first occurrence in the text. */
export function findSymbol(text: string, symbol: string, line?: number): Pos | null {
  const re = new RegExp(`(^|[^\\w$])(${symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?![\\w$])`);
  const lines = text.split('\n');
  const scan = line ? [line - 1] : lines.keys();
  for (const i of scan) {
    const match = lines[i] !== undefined ? re.exec(lines[i]) : null;
    if (match) {
      return { line: i, character: match.index + match[1].length };
    }
  }

  return null;
}
