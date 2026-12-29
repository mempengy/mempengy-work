// Which kinds of chat are left out where, as conditions on a query.
import { sql } from 'kysely';
import { kindsWith } from '@mempengy/shared/thread-kinds';
import type { ThreadKind } from '../../domains';

/** A chat of one of these kinds belongs to another chat: it is left out of the chat list and of search. */
const HIDDEN_KINDS: ThreadKind[] = ['side', 'agent'];
const internalKinds = (): ThreadKind[] => ['side', 'agent', ...kindsWith('isInternal')];

/** Legacy chats with a null kind are visible. */
const excludeKinds = (column: string, kinds: ThreadKind[]) => sql<boolean>`(${sql.ref(column)} IS NULL OR ${sql.ref(column)} NOT IN (${sql.join(kinds)}))`;

export const listedSql = (columnRef = 'kind') => excludeKinds(columnRef, HIDDEN_KINDS);
export const userChatsOnlySql = (columnRef = 'kind') => excludeKinds(columnRef, internalKinds());
