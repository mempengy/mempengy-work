import { join } from 'node:path';
import { scopeBlobsToOwner } from '../owned-stores';
import { ArtifactStore } from '../artifacts';
import { AttachmentStore } from '../attachments';
import { connectCoreData } from '../data/connect-core';
import { createDatabaseFiles } from '../data/database';
import { EventBus } from '../event-bus';
import { BlobLedger, storageUsageOf, trackBlobs, type StorageLimits } from '../blob-quota';
import type { StorageUsage } from '@mempengy/shared/storage-limits';
import { AnchorFollower } from '../anchor-follow';
import type { AppPaths } from '../paths';
import { storageRegistry, type BlobStore } from '../storage';
import type { ProjectStore } from '../projects';
import { serveFrames, type FrameServer } from '../frame-scheme';
import { tryElectron } from '../ipc/electron-ui';
import type { Models } from './models';
import { SnapshotStore } from '../snapshots';

const NOOP_FRAMES: FrameServer = { serve: () => undefined };

export interface StoreOptions {
  /** What each user may store. Read at each save, so a change of policy applies at once. Left out, there are no limits. */
  limits?: () => StorageLimits;
  blobs?: BlobStore;
  blobUrl?: string;
}

/** Where everyone's files are kept. Each read and write is narrowed to whoever is asking. */
export function createBlobStores(paths: AppPaths, { appDb }: Pick<Models, 'appDb'>, options: StoreOptions = {}) {
  const limits: () => StorageLimits = options.limits ?? (() => ({}));
  const ledger = new BlobLedger(appDb);
  const rawBlobs = options.blobs ?? storageRegistry.createLazyBlobStore(options.blobUrl, { defaultDir: paths.history });
  // The owner's view is outermost, so a blob that is not the caller's is never reached by the ledger or the limits.
  const rootBlobs = scopeBlobsToOwner(trackBlobs(rawBlobs, ledger, limits));
  const blobs = rootBlobs.scope('blobs');

  /** What the current user has stored and may store, or nothing when the server sets no limit. */
  const storageUsage = async (): Promise<StorageUsage | undefined> => {
    const { quotaBytes, maxUploadBytes } = limits();

    return quotaBytes === undefined && maxUploadBytes === undefined ? undefined : storageUsageOf(ledger, limits());
  };

  return { storageUsage, rootBlobs, blobs };
}

/** Desktop keeps workspace snapshots in a local repository. */
export function createProcessStores(paths: AppPaths, models: Pick<Models, 'appDb'>, options: StoreOptions = {}) {
  const blobs = createBlobStores(paths, models, options);
  const snapshots = new SnapshotStore(join(paths.history, 'snapshots'));

  return { ...blobs, snapshots };
}

export type ProcessStores = ReturnType<typeof createProcessStores>;

/** One user's documents, comments, attachments and projects. Features attach to these, so each user has their own set. */
export function createUserStores(
  { rootBlobs, blobs }: Pick<ProcessStores, 'rootBlobs' | 'blobs'>,
  { appDb, appData }: Pick<Models, 'appDb' | 'appData'>,
  { projects, frames }: { projects: ProjectStore; frames: FrameServer }
) {
  const files = connectCoreData(createDatabaseFiles(appDb, { artifacts: blobs, attachments: rootBlobs.scope('attachments') }));
  const artifacts = new ArtifactStore(files.artifacts);
  const { comments } = appData;
  artifacts.anchors = new AnchorFollower(comments, async (threadId, docId) => {
    const moved = await artifacts.get(threadId, docId);
    if (moved) {
      artifacts.onChange?.(threadId, docId, moved.version, moved.actor);
    }
  });
  const bus = new EventBus();
  const attachments = new AttachmentStore(files.attachments);
  const rootOfThread = async (threadId: string) => {
    try {
      return await projects.rootOf(threadId);
    } catch {
      return null;
    }
  };

  return { files, artifacts, comments, projects, bus, attachments, frames, rootOfThread };
}

/** The frame server of an app with one user: Electron's, or nothing outside it. */
export function createAppFrames(): FrameServer {
  return tryElectron() ? serveFrames() : NOOP_FRAMES;
}

export type Stores = ProcessStores & ReturnType<typeof createUserStores>;
