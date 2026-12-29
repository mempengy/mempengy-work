import type { AppDb } from '../../domains';

/** The server's database, which has to be able to put several operations into one transaction. */
export function joined<Result>(appDb: AppDb, work: () => Promise<Result>): Promise<Result> {
  if (!appDb.runJoined) {
    throw new Error('Containers need a database whose transactions can join (PostgreSQL).');
  }

  return appDb.runJoined(work);
}
