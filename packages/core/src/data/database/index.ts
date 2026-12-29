// The data as this process keeps it: in its database. Only the side that has the database makes this.
import type { AppDb } from '../../domains';
import type { CoreData } from '../types';
import { DatabaseClaims } from './claims';
import { DatabaseComments } from './comments';
import { DatabaseTranscripts } from './transcripts';
import { DatabaseProjects } from './projects';
import { DatabaseUsage } from './usage';

export interface DatabaseData extends CoreData {
  usage: DatabaseUsage;
}

export function createDatabaseData(db: AppDb): DatabaseData {
  return {
    usage: new DatabaseUsage(db),
    claims: new DatabaseClaims(db),
    comments: new DatabaseComments(db),
    transcripts: new DatabaseTranscripts(db),
    projects: new DatabaseProjects(db)
  };
}
