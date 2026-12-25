import { join } from 'node:path';
import { ArtifactStore } from '../artifacts';
import { AttachmentStore } from '../attachments';
import { CommentStore } from '../comments';
import { EventBus } from '../event-bus';
import { MemoryStore } from '../memory';
import { AnchorFollower } from '../anchor-follow';
import type { AppPaths } from '../paths';
import { ProjectStore } from '../projects';
import { ShownStore } from '../shown';
import { serveFrames } from '../shown-protocol';
import type { Models } from './models';
import { SnapshotStore } from '../snapshots';

/** What is saved for the chats. */
export function createStores(paths: AppPaths, models: Models) {
  const { db } = models;
  const artifacts = new ArtifactStore(db);
  const comments = new CommentStore(db);
  artifacts.anchors = new AnchorFollower(comments, (threadId, docId) => {
    const moved = artifacts.get(threadId, docId);
    if (moved) {
      artifacts.onChange?.(threadId, docId, moved.version, moved.actor);
    }
  });
  const projects = new ProjectStore(db, paths.workspaces, [paths.root, paths.cache]);
  const bus = new EventBus();
  const attachments = new AttachmentStore(join(paths.history, 'attachments'));
  const shown = new ShownStore(join(paths.history, 'shown'));
  serveFrames(shown);
  const memory = new MemoryStore(join(paths.user, 'memory.json'));
  const rootOfThread = (threadId: string) => {
    try {
      return projects.rootOf(threadId);
    } catch {
      return null;
    }
  };

  // One for the app: two would write to the same private repository at once.
  const snapshots = new SnapshotStore(join(paths.history, 'snapshots'));

  return { artifacts, comments, projects, bus, attachments, shown, memory, rootOfThread, snapshots };
}

export type Stores = ReturnType<typeof createStores>;
