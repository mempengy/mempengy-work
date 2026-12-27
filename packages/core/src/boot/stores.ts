import { join } from 'node:path';
import { scopeBlobsToOwner } from '../owned-stores';
import { ArtifactStore } from '../artifacts';
import { AttachmentStore } from '../attachments';
import { CommentStore } from '../comments';
import { EventBus } from '../event-bus';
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
  frames?: FrameServer;
  blobs?: BlobStore;
  blobUrl?: string;
}

/** What is saved for the chats. */
export function createStores(paths: AppPaths, models: Models, projects: ProjectStore, options: StoreOptions = {}) {
  const { appDb } = models;
  const rootBlobs = scopeBlobsToOwner(options.blobs ?? storageRegistry.createLazyBlobStore(options.blobUrl, { defaultDir: paths.history }));
  const blobs = rootBlobs.scope('blobs');
  const artifacts = new ArtifactStore(appDb, Date.now, blobs);
  const comments = new CommentStore(appDb);
  artifacts.anchors = new AnchorFollower(comments, async (threadId, docId) => {
    const moved = await artifacts.get(threadId, docId);
    if (moved) {
      artifacts.onChange?.(threadId, docId, moved.version, moved.actor);
    }
  });
  const bus = new EventBus();
  const attachments = new AttachmentStore(rootBlobs.scope('attachments'));
  const frames = options.frames ?? (tryElectron() ? serveFrames() : NOOP_FRAMES);
  const rootOfThread = async (threadId: string) => {
    try {
      return await projects.rootOf(threadId);
    } catch {
      return null;
    }
  };

  // One for the app: two would write to the same private repository at once.
  const snapshots = new SnapshotStore(join(paths.history, 'snapshots'));

  return { rootBlobs, blobs, artifacts, comments, projects, bus, attachments, frames, rootOfThread, snapshots };
}

export type Stores = ReturnType<typeof createStores>;
