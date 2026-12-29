// A data half that hands its database to the test, for tests of the database a host opens for a feature. A real data half never does:
// its working half gets only operations on plain values.
import { z } from 'zod';
import type { FeatureContext } from '@mempengy/core/contrib-host/types';
import type { FeatureData } from '@mempengy/core/data/database/feature-data';
import { read, type OperationTable } from '@mempengy/core/data/operation-table';
import type { FeatureDb, NamedMigrations } from '@mempengy/core/storage';

interface Raw<Schema> {
  raw: { handle(): Promise<FeatureDb<Schema>> };
}

export function rawDataHalf<Schema>(migrations: NamedMigrations) {
  const operations: OperationTable<Raw<Schema>> = { 'raw.handle': read(z.tuple([])) };
  const dataHalf: FeatureData<Schema, Raw<Schema>> = { migrations, operations, implement: ({ db }) => ({ raw: { handle: async () => db } }) };

  return { dataHalf, openDatabase: (context: FeatureContext) => context.dataClient(operations).raw.handle() };
}
