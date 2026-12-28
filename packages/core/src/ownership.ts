import { AsyncLocalStorage } from 'node:async_hooks';
import {
  AndNode,
  BinaryOperationNode,
  ColumnNode,
  JoinNode,
  OperationNodeTransformer,
  OperatorNode,
  PrimitiveValueListNode,
  ReferenceNode,
  SelectionNode,
  SelectQueryNode,
  TableNode,
  ValueListNode,
  ValueNode,
  ValuesNode,
  WhereNode,
  type AliasNode,
  type DeleteQueryNode,
  type IdentifierNode,
  type InsertQueryNode,
  type JoinType,
  type KyselyPlugin,
  type OnConflictNode,
  type OperationNode,
  type PluginTransformQueryArgs,
  type PluginTransformResultArgs,
  type QueryResult,
  type RootOperationNode,
  type SelectQueryNode as SelectQueryNodeType,
  type UnknownRow,
  type UpdateQueryNode
} from 'kysely';
import type { SchemaDef } from './storage/contracts/schema';

/** Whose data a request may touch. `local` is the single-user server and Desktop: every row written before the Hub is theirs. */
export const LOCAL_OWNER_ID = 'local';

type Scope = { ownerId: string } | { isUnscoped: true };

const scope = new AsyncLocalStorage<Scope>();

/** What work with no user does. 'single-user' (Desktop, CLI, unit tests): it is `local`'s. 'log': as that, with one warning per place. 'refuse': it throws. */
export type MissingOwnerPolicy = 'single-user' | 'log' | 'refuse';

let missingOwnerPolicy: MissingOwnerPolicy = 'single-user';
/** The places already warned about. */
const warnedPlaces = new Set<string>();

/** Set by the program that starts the app, in code: nothing a person can set from outside, such as an environment variable, changes it. */
export function setMissingOwnerPolicy(policy: MissingOwnerPolicy): void {
  missingOwnerPolicy = policy;
  warnedPlaces.clear();
}

/** The first stack frame that is the app's own code and not this file: a file, a line and a function name, nothing of the user's data. */
function findCallSite(): string {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 40;
  const frames = new Error().stack?.split('\n').slice(1) ?? [];
  Error.stackTraceLimit = limit;
  const isOwnCode = (frame: string) => !/[\\/]ownership\.[tj]s:|[\\/]node_modules[\\/]|node:/.test(frame);

  return frames.find(isOwnCode)?.trim() ?? 'an unknown place';
}

/** The owner of work that named none, as far as the policy allows there to be one. */
function ownerWhenMissing(): string {
  if (missingOwnerPolicy === 'refuse') {
    throw new Error(
      'No user is behind this work. Enter one with runAsOwner, or ask for every user explicitly with runUnscoped (work that did has no single owner to name).'
    );
  }

  if (missingOwnerPolicy === 'log') {
    const place = findCallSite();
    if (!warnedPlaces.has(place)) {
      warnedPlaces.add(place);
      console.warn(`[owner] Work with no user behind it was taken as the local user's ${place}`);
    }
  }

  return LOCAL_OWNER_ID;
}

/** Runs `work` so that every database query inside it, however deep, sees only `ownerId`'s rows and writes rows as them. */
export function runAsOwner<Result>(ownerId: string, work: () => Result): Result {
  if (!ownerId) {
    throw new Error('An owner is required');
  }

  return scope.run({ ownerId }, work);
}

/**
 * Runs `work` with no owner filter at all. For code that must see every user's rows by design, such as a quota sweep or the
 * start-up resume of interrupted runs, which then re-enters {@link runAsOwner} for each row it handles.
 */
export function runUnscoped<Result>(work: () => Result): Result {
  return scope.run({ isUnscoped: true }, work);
}

/** Whether the caller asked to see every user's data. */
export function isUnscopedNow(): boolean {
  const current = scope.getStore();

  return Boolean(current && 'isUnscoped' in current);
}

/**
 * Who should hear an event sent from here: one owner's clients, or everyone when the sender is not acting for anyone in particular
 * (system work, or code outside any request).
 */
export function currentAudience(): { ownerId: string } | undefined {
  const current = scope.getStore();

  return current && 'ownerId' in current ? { ownerId: current.ownerId } : undefined;
}

/** What the database should be told about who is asking: an owner, or that the caller may see every owner's rows. */
export function scopeSettings(): { ownerId: string; isUnscoped: boolean } {
  // Work that sees every row names no owner: the database's rule lets it through on `isUnscoped` alone.
  return isUnscopedNow() ? { ownerId: '', isUnscoped: true } : { ownerId: currentOwnerId(), isUnscoped: false };
}

/** The owner of the current request. With none, what happens is the {@link MissingOwnerPolicy}'s to say. */
export function currentOwnerId(): string {
  const current = scope.getStore();

  return current && 'ownerId' in current ? current.ownerId : ownerWhenMissing();
}

/** How a table is tied to a user: it has an `owner_id` column, or it points at a row that does. */
export type TableOwnership = { kind: 'owner'; column: string } | { kind: 'child'; column: string; parent: string; parentColumn: string };

export type OwnershipMap = Record<string, TableOwnership>;

const OWNER_COLUMN = 'owner_id';

/**
 * Works out from the declared schemas which tables belong to a user. A table is owned when it has `owner_id` or a foreign key to an owned
 * table. Extra links that a schema does not declare go in `extra`. Tables that end up in neither group are returned in `unowned`, and a
 * test requires that list to be empty, so a new table cannot be added without deciding whose it is.
 */
export function deriveOwnership(
  schemas: readonly SchemaDef[],
  extra: Record<string, { column: string; parent: string; parentColumn: string }> = {},
  /** Tables that are deliberately not narrowed per user. Say why where they are listed. */
  exempt: readonly string[] = []
): { map: OwnershipMap; unowned: string[] } {
  const map: OwnershipMap = {};
  const tables = schemas.flatMap((schema) => Object.entries(schema.tables));
  let isChanging = true;
  while (isChanging) {
    isChanging = false;
    for (const [name, definition] of tables) {
      if (map[name]) {
        continue;
      }

      if (OWNER_COLUMN in definition.columns) {
        map[name] = { kind: 'owner', column: OWNER_COLUMN };
        isChanging = true;
        continue;
      }

      const link =
        extra[name] ??
        Object.entries(definition.columns)
          .filter(([, column]) => column.references && map[column.references.table])
          .map(([column, { references }]) => ({ column, parent: references!.table, parentColumn: references!.column }))[0];
      if (link && map[link.parent]) {
        map[name] = { kind: 'child', ...link };
        isChanging = true;
      }
    }
  }

  return { map, unowned: tables.map(([name]) => name).filter((name) => !map[name] && !exempt.includes(name)) };
}

function equalsOwner(table: string, column: string, ownerId: string): OperationNode {
  return BinaryOperationNode.create(
    ReferenceNode.create(ColumnNode.create(column), TableNode.create(table)),
    OperatorNode.create('='),
    ValueNode.create(ownerId)
  );
}

/** `SELECT parentColumn FROM parent WHERE <parent is the user's>`, built so the parent's own rule applies. */
function ownedKeys(map: OwnershipMap, table: string, keyColumn: string, ownerId: string): SelectQueryNodeType {
  const base = SelectQueryNode.cloneWithSelections(SelectQueryNode.createFrom([TableNode.create(table)]), [SelectionNode.create(ColumnNode.create(keyColumn))]);
  const condition = predicateFor(map, table, table, ownerId);

  return { ...base, where: WhereNode.create(condition) };
}

/** The condition that keeps only the user's rows of `table`, with its columns written against `reference` (the alias, if any). */
function predicateFor(map: OwnershipMap, table: string, reference: string, ownerId: string): OperationNode {
  const rule = map[table];
  if (rule.kind === 'owner') {
    return equalsOwner(reference, rule.column, ownerId);
  }

  return BinaryOperationNode.create(
    ReferenceNode.create(ColumnNode.create(rule.column), TableNode.create(reference)),
    OperatorNode.create('in'),
    ownedKeys(map, rule.parent, rule.parentColumn, ownerId)
  );
}

interface TableUse {
  table: string;
  reference: string;
}

function identifierName(node: OperationNode): string | undefined {
  return node.kind === 'IdentifierNode' ? (node as IdentifierNode).name : undefined;
}

/** The table a FROM or JOIN entry reads, if it is a plain (possibly aliased) table. */
function tableUse(node: OperationNode): TableUse | undefined {
  if (node.kind === 'TableNode') {
    const name = (node as TableNode).table.identifier.name;

    return { table: name, reference: name };
  }

  if (node.kind === 'AliasNode') {
    const alias = node as AliasNode;
    const inner = tableUse(alias.node);
    const aliasName = identifierName(alias.alias);

    return inner && aliasName ? { table: inner.table, reference: aliasName } : undefined;
  }

  return undefined;
}

function andAll(conditions: OperationNode[]): OperationNode {
  return conditions.reduce((left, right) => AndNode.create(left, right));
}

const JOINS_WITH_ON: readonly JoinType[] = ['InnerJoin', 'LeftJoin', 'RightJoin', 'FullJoin'];

/**
 * Narrows every query to the current owner's rows. Selects, updates and deletes gain a condition for each owned table they read, joins
 * carry theirs in the ON clause, inserts take the owner from the request whatever the caller passed, and an upsert can no longer
 * overwrite another user's row that happens to share a key.
 */
export class OwnerScopeTransformer extends OperationNodeTransformer {
  constructor(
    private readonly map: OwnershipMap,
    private readonly ownerId: string
  ) {
    super();
  }

  private conditionsFor(uses: (TableUse | undefined)[]): OperationNode[] {
    return uses.flatMap((use) => (use && this.map[use.table] ? [predicateFor(this.map, use.table, use.reference, this.ownerId)] : []));
  }

  private withWhere(where: WhereNode | undefined, conditions: OperationNode[]): WhereNode | undefined {
    if (conditions.length === 0) {
      return where;
    }

    const added = andAll(conditions);

    return where ? WhereNode.cloneWithOperation(where, 'And', added) : WhereNode.create(added);
  }

  /** Joins keep their rule in ON, so an outer join stays outer. Joins that cannot (cross, lateral) return their rule for the WHERE. */
  private scopeJoins(joins: ReadonlyArray<JoinNode> | undefined): { joins: ReadonlyArray<JoinNode> | undefined; leftover: OperationNode[] } {
    const leftover: OperationNode[] = [];
    const scoped = joins?.map((join) => {
      const conditions = this.conditionsFor([tableUse(join.table)]);
      if (conditions.length === 0) {
        return join;
      }

      if (!JOINS_WITH_ON.includes(join.joinType)) {
        leftover.push(...conditions);

        return join;
      }

      const condition = andAll(conditions);

      return join.on ? JoinNode.cloneWithOn(join, condition) : JoinNode.createWithOn(join.joinType, join.table, condition);
    });

    return { joins: scoped, leftover };
  }

  protected override transformSelectQuery(node: SelectQueryNodeType, queryId?: Parameters<OperationNodeTransformer['transformNode']>[1]): SelectQueryNodeType {
    const transformed = super.transformSelectQuery(node, queryId);
    const { joins, leftover } = this.scopeJoins(transformed.joins);
    const conditions = [...this.conditionsFor((transformed.from?.froms ?? []).map(tableUse)), ...leftover];

    return { ...transformed, joins, where: this.withWhere(transformed.where, conditions) };
  }

  protected override transformUpdateQuery(node: UpdateQueryNode, queryId?: Parameters<OperationNodeTransformer['transformNode']>[1]): UpdateQueryNode {
    const transformed = super.transformUpdateQuery(node, queryId);
    const { joins, leftover } = this.scopeJoins(transformed.joins);
    const targets = [transformed.table ? tableUse(transformed.table) : undefined, ...(transformed.from?.froms ?? []).map(tableUse)];

    return { ...transformed, joins, where: this.withWhere(transformed.where, [...this.conditionsFor(targets), ...leftover]) };
  }

  protected override transformDeleteQuery(node: DeleteQueryNode, queryId?: Parameters<OperationNodeTransformer['transformNode']>[1]): DeleteQueryNode {
    const transformed = super.transformDeleteQuery(node, queryId);
    const { joins, leftover } = this.scopeJoins(transformed.joins);
    const targets = (transformed.from?.froms ?? []).map(tableUse);

    return { ...transformed, joins, where: this.withWhere(transformed.where, [...this.conditionsFor(targets), ...leftover]) };
  }

  protected override transformInsertQuery(node: InsertQueryNode, queryId?: Parameters<OperationNodeTransformer['transformNode']>[1]): InsertQueryNode {
    const transformed = super.transformInsertQuery(node, queryId);
    const table = transformed.into?.table.identifier.name;
    const rule = table ? this.map[table] : undefined;
    if (!table || !rule || rule.kind !== 'owner') {
      return transformed;
    }

    const withOwner = this.insertWithOwner(transformed, rule.column);
    const upsert = withOwner.onConflict;

    return upsert ? { ...withOwner, onConflict: this.scopeUpsert(upsert, table, rule.column) } : withOwner;
  }

  private insertWithOwner(node: InsertQueryNode, column: string): InsertQueryNode {
    if (!node.values || node.values.kind !== 'ValuesNode') {
      throw new Error('Rows of an owned table must be inserted with VALUES so the owner can be set');
    }

    const columns = node.columns ?? [];
    const index = columns.findIndex((candidate) => candidate.column.name === column);
    const ownerColumns = index === -1 ? [...columns, ColumnNode.create(column)] : columns;
    const rows = (node.values as ValuesNode).values.map((row) => {
      const values = [...row.values];
      if (index === -1) {
        values.push(row.kind === 'PrimitiveValueListNode' ? this.ownerId : ValueNode.create(this.ownerId));
      } else {
        values[index] = row.kind === 'PrimitiveValueListNode' ? this.ownerId : ValueNode.create(this.ownerId);
      }

      return row.kind === 'PrimitiveValueListNode' ? PrimitiveValueListNode.create(values) : ValueListNode.create(values as OperationNode[]);
    });

    return { ...node, columns: ownerColumns, values: ValuesNode.create(rows) };
  }

  /** An upsert on a shared key updates only the user's own row; against someone else's it does nothing instead of overwriting. */
  private scopeUpsert(upsert: OnConflictNode, table: string, column: string): OnConflictNode {
    if (!upsert.updates || upsert.updates.length === 0) {
      return upsert;
    }

    const condition = equalsOwner(table, column, this.ownerId);

    return { ...upsert, updateWhere: upsert.updateWhere ? WhereNode.cloneWithOperation(upsert.updateWhere, 'And', condition) : WhereNode.create(condition) };
  }
}

/**
 * Applies {@link OwnerScopeTransformer} to every query, using whoever {@link runAsOwner} says is asking. A plugin that is bound to an owner
 * belongs to them: a query made while acting for someone else is refused, and with nobody acting it is the bound owner's.
 */
export class OwnerScopePlugin implements KyselyPlugin {
  constructor(
    private readonly map: OwnershipMap,
    private readonly options: { boundTo?: string } = {}
  ) {}

  transformQuery({ node }: PluginTransformQueryArgs): RootOperationNode {
    const current = scope.getStore();
    if (current && 'isUnscoped' in current) {
      return node;
    }

    const actingFor = current && 'ownerId' in current ? current.ownerId : undefined;
    const { boundTo } = this.options;
    if (boundTo !== undefined && actingFor !== undefined && actingFor !== boundTo) {
      throw new Error('This database belongs to another user');
    }

    const ownerId = boundTo ?? actingFor ?? ownerWhenMissing();

    return new OwnerScopeTransformer(this.map, ownerId).transformNode(node) as RootOperationNode;
  }

  transformResult({ result }: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> {
    return Promise.resolve(result);
  }
}
