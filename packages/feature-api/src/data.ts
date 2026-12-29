/**
 * What a feature's data half (`packages/features/src/<id>/data/`) may use beside what `main.ts` exports: the database itself. Only
 * the data half imports from here; the working half of a feature has no database. This file only re-exports.
 */
export type { FeatureDb } from '@mempengy/core/storage/contracts/rdbms';
export { insertReturningId } from '@mempengy/core/storage/helpers';
