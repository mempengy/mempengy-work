// Queries written as SQL, which `OwnerScopePlugin` cannot narrow: it only checks that they say whose rows they mean.
import { RawNode } from 'kysely';

/** The text of a hand-written query, with that of the pieces it is put together from. */
function rawTextOf({ sqlFragments, parameters }: RawNode): string {
  const nested = parameters.map((parameter) => (RawNode.is(parameter) ? rawTextOf(parameter) : ''));

  return sqlFragments.map((fragment, index) => fragment + (nested[index] ?? '')).join('');
}

/** Refuses a hand-written query that reads or writes users' tables by name without saying whose rows it means. */
export function assertNamesOwner(node: RawNode, ownerColumn: string, isOwned: (table: string) => boolean): void {
  const text = rawTextOf(node);
  if (text.includes(ownerColumn)) {
    return;
  }

  const named = [...text.matchAll(/\b(?:from|join|into|update)\s+["`]?(\w+)/gi)].map((match) => match[1]);
  const owned = named.find(isOwned);
  if (owned) {
    throw new Error(`A hand-written query on "${owned}" does not say whose rows it means. Add ownedBySql, or run it with runUnscoped.`);
  }
}
