// The data halves of the features, set up for one user in the control plane: the side of a feature that runs here.
import type { MainFeature } from '../../contrib-host/types';
import type { FeatureDatabases } from '../../contrib-host/feature-databases';
import type { FeatureData } from '../../data/database/feature-data';
import { blobsOfOwner } from '../../contrib-host/owner-binding';
import { runAsOwner } from '../../ownership';
import type { BlobStore } from '../../storage';

export interface FeatureDataOfUser {
  id: string;
  operations: object;
  implementation: object;
}

export interface UserDataParts {
  features: readonly MainFeature[];
  databases: FeatureDatabases;
  /** Where every user's files are, counted against their limit. */
  rootBlobs: BlobStore;
}

export async function openFeatureData({ features, databases, rootBlobs }: UserDataParts, ownerId: string): Promise<FeatureDataOfUser[]> {
  const opened: FeatureDataOfUser[] = [];
  for (const {
    manifest: { id },
    dataHalf
  } of features) {
    if (!dataHalf) {
      continue;
    }

    // What the declaration was checked against where it was written.
    const declared = dataHalf as unknown as FeatureData<unknown, object>;
    const implementation = await runAsOwner(ownerId, async () =>
      declared.implement({
        db: await databases.viewFor(ownerId, id, declared.migrations),
        ownerId,
        blobs: blobsOfOwner((work) => runAsOwner(ownerId, work), rootBlobs.scope(`contrib:${id}`))
      })
    );
    opened.push({ id, operations: declared.operations, implementation });
  }

  return opened;
}
