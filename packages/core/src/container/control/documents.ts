// A user's small documents (settings, secrets, connectors, plugins, feature documents) stored as per-field rows in Postgres.
// Each change runs under the user's row lock, so concurrent replicas never overwrite each other's fields.
import { isDeepStrictEqual } from 'node:util';
import { isRecord } from '@mempengy/shared/guards';
import type { AppDb } from '../../domains';
import { runAsOwner } from '../../ownership';
import type { Cipher } from '../../settings';
import { joined } from './database';

/** By row name: `<document>` and `<document>/<field>`. Sealed documents' fields are held decrypted in memory. */
export type Rows = Map<string, string>;

export type RowChanges = ReadonlyMap<string, string | null>;

/** The row that a change holds, so that the first change of a user waits its turn as every other one does. */
const LOCK = '';

/** Marker value on a document's own row when its fields live in `<document>/<field>` rows. */
const FIELDS_MARKER = '{}';

/** Documents whose field rows are encrypted at rest with `cipher`. */
const SEALED_DOCUMENTS = new Set(['mcp-oauth.json']);

const documentOf = (row: string): string => {
  const slash = row.indexOf('/');

  return slash < 0 ? row : row.slice(0, slash);
};

export const isSealedRow = (row: string) => row.includes('/') && SEALED_DOCUMENTS.has(documentOf(row));

/** Reads all `<document>/<field>` rows into a plain JS object. */
export function readObjectRows(rows: ReadonlyMap<string, string>, document: string): Record<string, unknown> {
  const prefix = `${document}/`;
  const entries = [...rows]
    .filter(([row]) => row.startsWith(prefix))
    .sort(([first], [second]) => first.localeCompare(second))
    .map(([row, content]) => [row.slice(prefix.length), JSON.parse(content) as unknown] as const);

  return Object.fromEntries(entries);
}

/** Reads a document as text: its raw content if stored whole, or pretty-printed JSON assembled from its field rows. */
export function readDocumentText(rows: ReadonlyMap<string, string>, document: string): string | undefined {
  const own = rows.get(document);
  if (own !== FIELDS_MARKER) {
    return own;
  }

  return JSON.stringify(readObjectRows(rows, document), null, 2);
}

/** Computes only the changed or deleted `<document>/<field>` rows between `rows` and `next`. */
export function diffObjectRows(rows: ReadonlyMap<string, string>, document: string, next: Record<string, unknown>): Map<string, string | null> {
  const changes = new Map<string, string | null>();
  if (rows.get(document) !== FIELDS_MARKER) {
    changes.set(document, FIELDS_MARKER);
  }

  const prefix = `${document}/`;
  for (const [field, value] of Object.entries(next)) {
    if (value === undefined) {
      continue;
    }

    const row = `${prefix}${field}`;
    const before = rows.get(row);
    if (before === undefined || !isDeepStrictEqual(JSON.parse(before), value)) {
      changes.set(row, JSON.stringify(value));
    }
  }

  for (const row of rows.keys()) {
    if (row.startsWith(prefix)) {
      const field = row.slice(prefix.length);
      if (!Object.hasOwn(next, field) || next[field] === undefined) {
        changes.set(row, null);
      }
    }
  }

  return changes;
}

/** Computes row changes for a document written as text (field-by-field if it is a JSON object, whole row otherwise). */
export function diffDocumentText(rows: ReadonlyMap<string, string>, document: string, text: string): Map<string, string | null> {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (isRecord(parsed)) {
      return diffObjectRows(rows, document, parsed);
    }
  } catch {
    // Not a JSON object: store as a whole text row.
  }

  const changes = new Map<string, string | null>();
  if (rows.get(document) !== text) {
    changes.set(document, text);
  }

  const prefix = `${document}/`;
  for (const row of rows.keys()) {
    if (row.startsWith(prefix)) {
      changes.set(row, null);
    }
  }

  return changes;
}

export function applyRowChanges(rows: Rows, changes: RowChanges): void {
  for (const [row, content] of changes) {
    if (content === null) {
      rows.delete(row);
    } else {
      rows.set(row, content);
    }
  }
}

export class UserDocuments {
  constructor(
    private readonly db: AppDb,
    private readonly cipher: Cipher,
    /** Told after a change is committed which rows changed. */
    private readonly onChanged: (ownerId: string, names: string[]) => void = () => undefined
  ) {}

  /** Every row, as it is now. */
  async rows(ownerId: string): Promise<Rows> {
    return runAsOwner(ownerId, () => this.load());
  }

  /** Reads one field row (`<document>/<field>`) directly without loading the user's other documents. */
  async getField<Value>(ownerId: string, document: string, field: string): Promise<Value | undefined> {
    const key = `${document}/${field}`;
    const row = await runAsOwner(ownerId, () => this.db.selectFrom('user_documents').select('content').where('name', '=', key).executeTakeFirst());
    if (!row) {
      return undefined;
    }

    const raw = isSealedRow(key) ? this.cipher.decrypt(row.content) : row.content;

    return JSON.parse(raw) as Value;
  }

  /** Writes one field row (`<document>/<field>`) under the user's lock, ensuring the parent document marker exists. */
  async putField(ownerId: string, document: string, field: string, value: unknown): Promise<void> {
    const key = `${document}/${field}`;
    const changes = new Map<string, string | null>([
      [document, FIELDS_MARKER],
      [key, JSON.stringify(value)]
    ]);
    await this.write(ownerId, changes);
  }

  /** Deletes one field row (`<document>/<field>`) under the user's lock. */
  async deleteField(ownerId: string, document: string, field: string): Promise<void> {
    await this.write(ownerId, new Map([[`${document}/${field}`, null]]));
  }

  /** Atomically reads and optionally replaces or deletes one field row (`<document>/<field>`) under the user's lock. */
  async updateField<Value, Result>(
    ownerId: string,
    document: string,
    field: string,
    work: (current: Value | undefined) => { next?: Value | null; result: Result } | Promise<{ next?: Value | null; result: Result }>
  ): Promise<Result> {
    const key = `${document}/${field}`;

    return this.inTransaction(ownerId, async (rows, record) => {
      const existing = rows.get(key);
      const current = existing === undefined ? undefined : (JSON.parse(existing) as Value);
      const { next, result } = await work(current);
      if (next === null) {
        record(new Map([[key, null]]));
      } else if (next !== undefined) {
        record(
          new Map([
            [document, FIELDS_MARKER],
            [key, JSON.stringify(next)]
          ])
        );
      }

      return result;
    });
  }

  /** Atomically reads and updates one whole document under the user's lock. */
  async updateDocument(ownerId: string, document: string, work: (current: string | undefined) => string | Promise<string>): Promise<void> {
    await this.inTransaction(ownerId, async (rows, record) => {
      const next = await work(readDocumentText(rows, document));
      const changes = diffDocumentText(rows, document, next);
      if (changes.size) {
        record(changes);
      }
    });
  }

  /** Runs `work` directly on the user's locked row map. */
  async updateRows<Result>(ownerId: string, work: (rows: Rows, record: (changes: RowChanges) => void) => Result | Promise<Result>): Promise<Result> {
    return this.inTransaction(ownerId, work);
  }

  /** Makes changes that were worked out on a copy: only the rows they name are touched. */
  async write(ownerId: string, changes: RowChanges): Promise<void> {
    await this.inTransaction(ownerId, (_rows, record) => record(changes));
  }

  private async inTransaction<Result>(ownerId: string, work: (rows: Rows, record: (changes: RowChanges) => void) => Result | Promise<Result>): Promise<Result> {
    const changed = new Map<string, string | null>();
    const result = await runAsOwner(ownerId, async () => {
      // Outside the transaction, so that two first changes meet here and then queue on the row.
      await this.db
        .insertInto('user_documents')
        .values({ owner_id: ownerId, name: LOCK, content: '', updated_at: Date.now() })
        .onConflict((conflict) => conflict.columns(['owner_id', 'name']).doNothing())
        .execute();

      return joined(this.db, async () => {
        await this.db.updateTable('user_documents').set({ updated_at: Date.now() }).where('name', '=', LOCK).execute();
        const value = await work(await this.load(), (changes) => changes.forEach((content, row) => changed.set(row, content)));
        await this.save(ownerId, changed);

        return value;
      });
    });
    if (changed.size) {
      this.onChanged(ownerId, [...changed.keys()]);
    }

    return result;
  }

  private async save(ownerId: string, changes: RowChanges): Promise<void> {
    for (const [name, content] of changes) {
      if (content === null) {
        await this.db.deleteFrom('user_documents').where('name', '=', name).execute();
        continue;
      }

      const row = { content: isSealedRow(name) ? this.cipher.encrypt(content) : content, updated_at: Date.now() };
      await this.db
        .insertInto('user_documents')
        .values({ owner_id: ownerId, name, ...row })
        .onConflict((conflict) => conflict.columns(['owner_id', 'name']).doUpdateSet(row))
        .execute();
    }
  }

  private async load(): Promise<Rows> {
    const rows = await this.db.selectFrom('user_documents').select(['name', 'content']).where('name', '!=', LOCK).execute();

    return new Map(rows.map((row) => [row.name, isSealedRow(row.name) ? this.cipher.decrypt(row.content) : row.content]));
  }
}
