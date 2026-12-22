import { join } from 'node:path';
import { ArtifactStore } from '../artifacts';
import { AttachmentStore } from '../attachments';
import { CommentStore } from '../comments';
import { createHuddle } from '../huddle/feature';
import { MemoryStore } from '../memory';
import type { AppPaths } from '../paths';
import { ProjectStore } from '../projects';
import { ShownStore } from '../shown';
import { serveFrames } from '../shown-protocol';
import { WorkerStore } from '../workers/store';
import type { Models } from './models';

/** What is saved for the chats. */
export function createStores(paths: AppPaths, { threads, settings }: Models) {
  const artifacts = new ArtifactStore(threads.db);
  const comments = new CommentStore(threads.db);
  const projects = new ProjectStore(threads.db, paths.workspaces, [paths.root, paths.cache]);
  const workers = new WorkerStore(threads.db, paths.workspaces);
  const huddle = createHuddle({ threads, settings });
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

  return { artifacts, comments, projects, workers, huddle, attachments, shown, memory, rootOfThread };
}

export type Stores = ReturnType<typeof createStores>;
