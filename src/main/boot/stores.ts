import { join } from 'node:path';
import { ArtifactStore } from '../artifacts';
import { AttachmentStore } from '../attachments';
import { CommentStore } from '../comments';
import { EventBus } from '../event-bus';
import { joinFirstParty } from '../first-party';
import { createFirstPartyFeatures } from '../first-party-features';
import { MemoryStore } from '../memory';
import { PinFollower } from '../pin-follow';
import type { AppPaths } from '../paths';
import { ProjectStore } from '../projects';
import { ShownStore } from '../shown';
import { serveFrames } from '../shown-protocol';
import { WorkerStore } from '../workers/store';
import type { Models } from './models';
import { SnapshotStore } from '../snapshots';

/** What is saved for the chats. */
export function createStores(paths: AppPaths, models: Models) {
  const { db } = models;
  const artifacts = new ArtifactStore(db);
  const comments = new CommentStore(db);
  artifacts.pins = new PinFollower(comments, (threadId, docId) => {
    const moved = artifacts.get(threadId, docId);
    if (moved) {
      artifacts.onChange?.(threadId, docId, moved.version, moved.actor);
    }
  });
  const projects = new ProjectStore(db, paths.workspaces, [paths.root, paths.cache]);
  const workers = new WorkerStore(db, paths.workspaces);
  const bus = new EventBus();
  const firstParty = joinFirstParty(createFirstPartyFeatures(paths, models));
  firstParty.listen(bus);
  projects.worktreeOf = (id) => workers.pathOf(id);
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

  return { artifacts, comments, projects, workers, bus, firstParty, attachments, shown, memory, rootOfThread, snapshots };
}

export type Stores = ReturnType<typeof createStores>;
