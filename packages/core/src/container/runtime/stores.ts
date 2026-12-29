// The user's documents, projects and saved work in the container, over the data client.
import { join } from 'node:path';
import { AnchorFollower } from '../../anchor-follow';
import { ArtifactStore } from '../../artifacts';
import { AttachmentStore } from '../../attachments';
import { EventBus } from '../../event-bus';
import type { AppPaths } from '../../paths';
import type { SessionStore } from '../../sessions';
import { SnapshotStore } from '../../snapshots';
import { createScratchBlobs } from '../../contrib-host/scratch-blobs';
import type { ContainerClients } from './data';
import { ContainerProjects, type ProjectProgress } from './projects';
import { SavedWorkKeeper } from './saved-work';
import type { ControlSession } from './session';

export function openStores(
  session: ControlSession,
  { core, container }: ContainerClients,
  { paths, workspaceRoot, sessions }: { paths: AppPaths; workspaceRoot: string; sessions: SessionStore }
) {
  const progressOf = (chatId: string, phase: 'project' | 'restoring' | 'ready' | 'failed', detail?: string) =>
    sessions.emit(chatId, { type: 'workspace_status', phase, ...(detail ? { detail } : {}), at: Date.now() });
  const progress: ProjectProgress = {
    starting: (chatId, name) => progressOf(chatId, 'project', name),
    restoring: (chatId) => progressOf(chatId, 'restoring'),
    ready: (chatId, notes) => {
      progressOf(chatId, 'ready');
      for (const message of notes) {
        sessions.emit(chatId, { type: 'notice', message });
      }
    },
    failed: (chatId, message) => progressOf(chatId, 'failed', message)
  };
  const keeper = new SavedWorkKeeper(session, container, join(paths.cache, 'saved-work'));
  const projects = new ContainerProjects(core.projects, workspaceRoot, keeper, progress);
  const artifacts = new ArtifactStore(core.artifacts);
  artifacts.anchors = new AnchorFollower(core.comments, async (threadId, docId) => {
    const moved = await artifacts.get(threadId, docId);
    if (moved) {
      artifacts.onChange?.(threadId, docId, moved.version, moved.actor);
    }
  });
  const rootBlobs = createScratchBlobs();
  const stores = {
    storageUsage: async () => undefined,
    rootBlobs,
    blobs: rootBlobs.scope('blobs'),
    snapshots: new SnapshotStore(join(paths.history, 'snapshots')),
    files: { artifacts: core.artifacts, attachments: core.attachments },
    artifacts,
    comments: core.comments,
    projects,
    bus: new EventBus(),
    attachments: new AttachmentStore(core.attachments),
    frames: { serve: () => undefined },
    rootOfThread: async (threadId: string) => {
      try {
        return await projects.rootOf(threadId);
      } catch {
        return null;
      }
    }
  };

  return { stores, keeper };
}
