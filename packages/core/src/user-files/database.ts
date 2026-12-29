import type { AppDb } from '../domains';
import type { Cipher } from '../settings/secrets';
import type { BlobStore } from '../storage';
import { DatabaseFolders } from './database-folders';
import { DatabaseTexts } from './database-texts';
import type { UserFiles } from './types';

/** Servers tell each other of changes, but one that was cut off for a moment misses them: a call this long after the last check looks first. */
const CHECK_AFTER_MS = 30_000;

export interface DatabaseFilesOptions {
  db: AppDb;
  ownerId: string;
  /** Where the archives of folders go. It counts them towards the user's storage limit. */
  blobs: BlobStore;
  cipher: Cipher;
  /** Where this server keeps its copies of the user's folders. */
  copiesDir: string;
  /** Tells the other servers that this user's files changed. */
  announce(): void;
}

/** A user's files in the server's database and blob store, so that any server of the deployment has them and none needs a shared disk. */
export async function openDatabaseFiles({ db, ownerId, blobs, cipher, copiesDir, announce }: DatabaseFilesOptions): Promise<UserFiles> {
  const texts = new DatabaseTexts({ db, ownerId, cipher, onSaved: announce });
  const folders = new DatabaseFolders({ db, ownerId, blobs, root: copiesDir, onSaved: announce });
  let checkedAt = Date.now();
  const listeners = new Set<(names: string[]) => void>();
  const tell = (names: string[]) => {
    if (names.length) {
      for (const listener of listeners) {
        listener(names);
      }
    }
  };

  // One thing at a time and in the order asked for, so what is written after a folder is saved after it.
  let queue: Promise<void> = Promise.resolve();
  let failureCount = 0;
  let lastFailure: unknown;
  const enqueue = (work: () => Promise<void>): Promise<void> => {
    const done = queue.then(work);
    queue = done.catch(() => undefined);

    return done;
  };

  /** Something to keep. Whoever waits for it hears that it failed, and so does the call it is part of. */
  const keep = (work: () => Promise<void>): Promise<void> => {
    const done = enqueue(work);
    done.catch((error: unknown) => {
      failureCount++;
      lastFailure = error;
      console.warn('[user files] Could not save:', error);
    });

    return done;
  };

  texts.onWritten = (name) =>
    void keep(async () => {
      try {
        if (await texts.save(name)) {
          tell([name]);
        }
      } catch (error) {
        texts.revert(name);
        tell([name]);
        throw error;
      }
    }).catch(() => undefined);

  const keepFolder = (name: string, save: () => Promise<void>): Promise<void> => {
    folders.unsaved.add(name);

    return keep(async () => {
      folders.unsaved.delete(name);
      try {
        await save();
      } catch (error) {
        await folders.revert(name);
        tell([name]);
        throw error;
      }
    });
  };

  const refresh = () => {
    checkedAt = Date.now();

    return enqueue(async () => tell([...(await folders.refresh()), ...(await texts.refresh())]));
  };

  await texts.refresh();
  await folders.open();

  return {
    isInDatabase: true,
    texts,
    folders: {
      root: folders.root,
      saved: (name) => keepFolder(name, () => folders.save(name)),
      removed: (name) => keepFolder(name, () => folders.remove(name))
    },
    keepDuring: async (work) => {
      if (Date.now() - checkedAt > CHECK_AFTER_MS) {
        await refresh().catch((error: unknown) => console.warn('[user files] Could not check for changes:', error));
      }

      const countBefore = failureCount;
      const result = await work();
      await queue;
      if (failureCount > countBefore) {
        throw lastFailure;
      }

      return result;
    },
    settled: () => queue,
    refresh,
    onChanged: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    }
  };
}
