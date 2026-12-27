// Row-level security for the owned tables: the database narrows every query to the rows of whoever the connection was told is asking.
// This is the second line behind `OwnerScopePlugin`. A query that forgot the owner filter, or a bug in it, still sees nothing of
// another user's, because the database refuses.
//
// How a connection says who is asking: each time a connection is taken from the pool it is given two session settings, `app.owner_id`
// and `app.unscoped`, from the request's scope (`scopeSettings`). A transaction keeps the connection it began on, so it keeps them too.
// The policies read those settings and nothing else.
import { sql, type Kysely } from 'kysely';
import type { RowSecurityReport, RowSecurityRules } from '../../../contracts/rdbms';

const POLICY = 'pengy_owner';

/** Where the two functions the policies call live. Qualified, because a feature's connection searches only its own schema. */
const FUNCTION_SCHEMA = 'public';

const quote = (identifier: string) => `"${identifier.replaceAll('"', '""')}"`;

/** The policy expression for one table: the user's own rows, or every row for work that is deliberately unscoped. */
function condition(table: string, rules: RowSecurityRules, seen = new Set<string>()): string {
  const rule = rules[table];
  const unscoped = `${FUNCTION_SCHEMA}.pengy_is_unscoped()`;
  if (rule.kind === 'owner') {
    return `(${quote(rule.column)} = ${FUNCTION_SCHEMA}.pengy_owner() OR ${unscoped})`;
  }

  if (seen.has(table)) {
    throw new Error(`Row security cannot follow the ownership of ${table} in a loop`);
  }

  // The parent's own policy applies inside the sub-query, so a child sees only the children of the user's parents.
  return `(${quote(rule.column)} IN (SELECT ${quote(rule.parentColumn)} FROM ${quote(rule.parent)}) OR ${unscoped})`;
}

/**
 * Turns row security on for each table in `rules`, in the schema `db` is connected to, and says whether this connection can get around
 * it. Safe to run on every start: the functions are replaced, and each policy is dropped and made again.
 */
export async function enforcePostgresRowSecurity(db: Kysely<unknown>, rules: RowSecurityRules): Promise<RowSecurityReport> {
  const tables = Object.keys(rules);

  await db.transaction().execute(async (transaction) => {
    // Two processes starting together would both replace the functions; one waits for the other.
    await sql`SELECT pg_advisory_xact_lock(7412001)`.execute(transaction);
    await sql
      .raw(
        `CREATE OR REPLACE FUNCTION ${FUNCTION_SCHEMA}.pengy_owner() RETURNS text LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.owner_id', true), '') $$`
      )
      .execute(transaction);
    await sql
      .raw(
        `CREATE OR REPLACE FUNCTION ${FUNCTION_SCHEMA}.pengy_is_unscoped() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT coalesce(current_setting('app.unscoped', true), 'off') = 'on' $$`
      )
      .execute(transaction);

    for (const table of tables) {
      const rule = condition(table, rules);
      await sql.raw(`ALTER TABLE ${quote(table)} ENABLE ROW LEVEL SECURITY`).execute(transaction);
      // Without FORCE the role that owns the table, which is the one the app connects as, would skip its own policies.
      await sql.raw(`ALTER TABLE ${quote(table)} FORCE ROW LEVEL SECURITY`).execute(transaction);
      await sql.raw(`DROP POLICY IF EXISTS ${POLICY} ON ${quote(table)}`).execute(transaction);
      await sql.raw(`CREATE POLICY ${POLICY} ON ${quote(table)} USING ${rule} WITH CHECK ${rule}`).execute(transaction);
    }
  });

  const role = await sql<{ role: string; bypasses: boolean }>`
    SELECT current_user AS role, (rolsuper OR rolbypassrls) AS bypasses FROM pg_roles WHERE rolname = current_user`.execute(db);

  return { tables: tables.length, role: role.rows[0]?.role ?? '', bypasses: Boolean(role.rows[0]?.bypasses) };
}
