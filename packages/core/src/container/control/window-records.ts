// The records as the window side writes them. The user's container holds a directory of chats, so it is told of what a window changes;
// its own writes go through another instance, and it is not told of those.
import { createDatabaseData, createDatabaseFiles, type DatabaseData } from '../../data/database';
import type { CoreData } from '../../data/types';
import type { AppDb } from '../../domains';
import { currentOwnerId } from '../../ownership';
import type { BlobStore } from '../../storage';
import type { ChatNotice, NoticeTopic } from '../protocol';

export type TellContainer = (ownerId: string, topic: NoticeTopic, payload?: unknown) => void;

export function createWindowRecords(appDb: AppDb, blobs: { artifacts: BlobStore; attachments: BlobStore }, tell: TellContainer) {
  const records: DatabaseData = createDatabaseData(appDb);
  records.threads.subscribe(({ id, chat }) => tell(currentOwnerId(), 'chat', { id, chat } satisfies ChatNotice));
  const core: CoreData = { ...records, ...createDatabaseFiles(appDb, blobs) };

  return { records, core };
}
