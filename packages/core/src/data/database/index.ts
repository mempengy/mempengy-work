// The data as this process keeps it: in its database. Only the side that has the database makes this.
import type { AppDb } from '../../domains';
import type { BlobStore } from '../../storage';
import type { CoreData, FileData } from '../types';
import { DatabaseArtifacts } from './artifacts';
import { DatabaseAttachments } from './attachments';
import { DatabaseCheckpoints } from './checkpoints';
import { DatabaseClaims } from './claims';
import { DatabaseComments } from './comments';
import { DatabaseThreads } from './threads';
import { DatabaseTranscripts } from './transcripts';
import { DatabaseProjects } from './projects';
import { DatabaseUsage } from './usage';

export interface DatabaseData extends Omit<CoreData, keyof FileData> {
  /** Also the source of the changes to chats, and what joins them to the other servers'. */
  threads: DatabaseThreads;
  usage: DatabaseUsage;
}

export function createDatabaseData(db: AppDb): DatabaseData {
  const threads = new DatabaseThreads(db);

  return {
    threads,
    checkpoints: new DatabaseCheckpoints(db),
    usage: new DatabaseUsage(db),
    claims: new DatabaseClaims(db),
    comments: new DatabaseComments(db),
    transcripts: new DatabaseTranscripts(db, (threadId) => threads.changed(threadId)),
    projects: new DatabaseProjects(db)
  };
}

/** Apart from the rest, which is opened before there is anywhere to keep files. */
export function createDatabaseFiles(db: AppDb, blobs: { artifacts: BlobStore; attachments: BlobStore }): FileData {
  return {
    artifacts: new DatabaseArtifacts(db, blobs.artifacts),
    attachments: new DatabaseAttachments(blobs.attachments)
  };
}
