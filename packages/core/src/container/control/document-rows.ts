// How a user's documents lie in rows. A document that is a JSON object has one row for each of its fields, so that things that change
// apart from each other do: a provider's key, a connector, a connector's sign-in, a feature's setting. A change writes only the rows of
// what it changed.
import { isDeepStrictEqual } from 'node:util';
import { isRecord } from '@mempengy/shared/guards';
import type { Cipher } from '../../settings';

/** By row name: `<document>` and `<document>/<field>`. A sealed document's fields are held as they read, not sealed. */
export type Rows = Map<string, string>;

/** What a document's own row holds when its fields are in rows of their own. */
const FIELDS = '{}';

/** `mcp.json` keeps its connectors one level down. */
const NESTED: Record<string, string> = { 'mcp.json': 'mcpServers' };

/** Encrypted as a whole where it is used, and field by field in its rows. */
const SEALED = new Set(['mcp-oauth.json']);

const documentOf = (row: string): string => {
  const slash = row.indexOf('/');

  return slash < 0 ? row : row.slice(0, slash);
};

export const isSealedRow = (row: string) => row.includes('/') && SEALED.has(documentOf(row));

function parseObject(text: string | undefined): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(text ?? '') as unknown;

    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** The fields a document is split into, or nothing for one that is kept whole. */
function fieldsOf(name: string, text: string, cipher: Cipher): Record<string, unknown> | undefined {
  const parsed = parseObject(SEALED.has(name) ? cipher.decrypt(text) : text);
  const nested = NESTED[name];
  if (!parsed || !nested) {
    return parsed;
  }

  return isRecord(parsed[nested]) ? parsed[nested] : {};
}

/** The text of a document as the stores read it, or nothing when it was never written. */
export function readDocument(rows: Rows, name: string, cipher: Cipher): string | undefined {
  const own = rows.get(name);
  if (own !== FIELDS) {
    return own;
  }

  const prefix = `${name}/`;
  const fields = Object.fromEntries(
    [...rows]
      .filter(([row]) => row.startsWith(prefix))
      .sort(([first], [second]) => first.localeCompare(second))
      .map(([row, content]) => [row.slice(prefix.length), JSON.parse(content) as unknown])
  );
  const nested = NESTED[name];
  const text = JSON.stringify(nested ? { [nested]: fields } : fields, null, 2);

  return SEALED.has(name) ? cipher.encrypt(text) : text;
}

/** What a write of a document changes: the new content by row name, or null for a row that goes. */
export function changesOf(rows: Rows, name: string, text: string, cipher: Cipher): Map<string, string | null> {
  const changes = new Map<string, string | null>();
  const fields = fieldsOf(name, text, cipher);
  const own = fields ? FIELDS : text;
  if (rows.get(name) !== own) {
    changes.set(name, own);
  }

  const prefix = `${name}/`;
  for (const [field, value] of Object.entries(fields ?? {})) {
    const row = `${prefix}${field}`;
    const before = rows.get(row);
    if (before === undefined || !isDeepStrictEqual(JSON.parse(before), value)) {
      changes.set(row, JSON.stringify(value));
    }
  }

  for (const row of rows.keys()) {
    if (row.startsWith(prefix) && !Object.hasOwn(fields ?? {}, row.slice(prefix.length))) {
      changes.set(row, null);
    }
  }

  return changes;
}

export function applyChanges(rows: Rows, changes: ReadonlyMap<string, string | null>): void {
  for (const [row, content] of changes) {
    if (content === null) {
      rows.delete(row);
    } else {
      rows.set(row, content);
    }
  }
}
