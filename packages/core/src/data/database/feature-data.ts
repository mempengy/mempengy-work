// The data half of a feature: the tables it keeps and the operations on them, declared as the core's are. It is the database side of
// the feature; the working half reaches what is kept only through the operations.
import type { FeatureDb, FeatureMigrations } from '../../contrib-host/feature-database';
import type { BlobStore } from '../../storage';
import type { OperationTable } from '../operation-table';

/** What a data half works with. All of it is one user's. */
export interface FeatureDataSide<Schema> {
  db: FeatureDb<Schema>;
  /** The feature's own part of the blob store. */
  blobs: BlobStore;
  ownerId: string;
}

export interface FeatureData<Schema, Families> {
  migrations: FeatureMigrations;
  operations: OperationTable<Families>;
  implement(side: FeatureDataSide<Schema>): Families;
}

/** A data half whatever its schema and families, for the host, which only passes it on. */
export interface DeclaredDataHalf {
  migrations: FeatureMigrations;
  operations: object;
  implement(side: never): object;
}
