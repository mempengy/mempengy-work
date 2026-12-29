// The records as the window side writes them. The user's container holds copies of some, so it is told of what a window changes; its own
// writes go through another instance, and it is not told of those.
import { createDatabaseData, createDatabaseFiles, type DatabaseData } from '../../data/database';
import { DatabaseProjects } from '../../data/database/projects';
import type { CoreData } from '../../data/types';
import type { AppDb } from '../../domains';
import { currentOwnerId } from '../../ownership';
import type { BlobStore } from '../../storage';
import { afterCommit } from '../../storage/transactions';
import type { ChatNotice, NoticeTopic } from '../protocol';

export type TellContainer = (ownerId: string, topic: NoticeTopic, payload?: unknown) => void;

class WindowProjects extends DatabaseProjects {
  constructor(
    db: AppDb,
    private readonly tell: TellContainer
  ) {
    super(db);
  }

  private async changing<Result>(change: Promise<Result>): Promise<Result> {
    const ownerId = currentOwnerId();
    const result = await change;
    afterCommit(() => this.tell(ownerId, 'projects'));

    return result;
  }

  override createWorkspace(...args: Parameters<DatabaseProjects['createWorkspace']>) {
    return this.changing(super.createWorkspace(...args));
  }

  override renameWorkspace(...args: Parameters<DatabaseProjects['renameWorkspace']>) {
    return this.changing(super.renameWorkspace(...args));
  }

  override deleteWorkspace(...args: Parameters<DatabaseProjects['deleteWorkspace']>) {
    return this.changing(super.deleteWorkspace(...args));
  }

  override createProject(...args: Parameters<DatabaseProjects['createProject']>) {
    return this.changing(super.createProject(...args));
  }

  override updateProject(...args: Parameters<DatabaseProjects['updateProject']>) {
    return this.changing(super.updateProject(...args));
  }

  override deleteProject(...args: Parameters<DatabaseProjects['deleteProject']>) {
    return this.changing(super.deleteProject(...args));
  }
}

export function createWindowRecords(appDb: AppDb, blobs: { artifacts: BlobStore; attachments: BlobStore }, tell: TellContainer) {
  const records: DatabaseData = { ...createDatabaseData(appDb), projects: new WindowProjects(appDb, tell) };
  records.threads.subscribe(({ id, chat }) => tell(currentOwnerId(), 'chat', { id, chat } satisfies ChatNotice));
  const core: CoreData = { ...records, ...createDatabaseFiles(appDb, blobs) };

  return { records, core };
}
