// Sets up a feature's data half for one user and connects the working half to it.
import type { DeclaredDataHalf, FeatureData, FeatureDataSide } from '../data/database/feature-data';
import { connectDirectly, connectFeatureData, type DataConnector } from '../data/feature-connection';
import type { OperationTable } from '../data/operation-table';
import { currentAudience, runAsOwner } from '../ownership';
import type { BlobStore } from '../storage';
import type { FeatureMigrations } from './feature-database';
import { withBoundMethods, type RunAsHostOwner } from './owner-binding';

/** A feature's data half as the host connected it. */
export interface ConnectedData {
  operations: OperationTable<never>;
  client: unknown;
}

export interface DataHalfHost<Schema> {
  ownerId: string;
  /** The feature's database as the owner sees it. */
  openView: (id: string, migrations: FeatureMigrations) => Promise<FeatureDataSide<Schema>['db']>;
  blobs: BlobStore;
  /** Left out, the working half calls the data half directly. */
  connect?: DataConnector;
}

export async function openDataHalf(
  featureId: string,
  declared: DeclaredDataHalf,
  { ownerId, openView, blobs, connect = connectDirectly }: DataHalfHost<unknown>
): Promise<ConnectedData> {
  // What the declaration was checked against where it was written.
  const dataHalf = declared as unknown as FeatureData<unknown, object>;
  const db = await openView(featureId, dataHalf.migrations);
  const { operations } = dataHalf;
  const implementation = dataHalf.implement({ db, ownerId, blobs });
  const connected = connectFeatureData({ featureId, operations, implementation, connect, ownerId });
  /** Runs as the host's owner, and refuses a call made while acting for another. */
  const runAsHost: RunAsHostOwner = (work) => {
    const acting = currentAudience();
    if (acting && acting.ownerId !== ownerId) {
      throw new Error('This feature host belongs to another user.');
    }

    return runAsOwner(ownerId, work);
  };

  const client = Object.fromEntries(Object.entries(connected as Record<string, object>).map(([family, part]) => [family, withBoundMethods(runAsHost, part)]));

  return { operations: operations as OperationTable<never>, client };
}
