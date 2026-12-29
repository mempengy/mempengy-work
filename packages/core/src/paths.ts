import { join } from 'node:path';

/** The folder name under Application Support and Caches: the app's bundle id (see electron-builder.yml). */
export const APP_ID = 'com.mempengy.work';

/**
 * Every folder the app keeps data in. `private` is hidden from sandboxed commands; `shared` is what they may read. A new kind of
 * data goes under one of the two, here, so that which side of the sandbox it is on is always a choice someone made.
 */
export function appPaths(root: string, cache: string) {
  const priv = join(root, 'private');
  const shared = join(root, 'shared');
  const history = join(priv, 'history');

  return {
    root,
    private: priv,
    /** Everything derived from chats. "Clear history" deletes this folder. */
    history,
    db: join(history, 'pengy.db'),
    /** Settings, keys and connector config. */
    config: join(priv, 'config'),
    /** What the user added: skills, plugins. */
    user: join(priv, 'user'),
    /** Electron's `userData`: cookies, local storage, Chromium's caches. */
    browser: join(priv, 'browser'),
    shared,
    workspaces: join(shared, 'workspaces'),
    /** The copy of the enabled skills that shell commands run scripts from. */
    skillsMirror: join(shared, 'skills'),
    /** The same for each user of a shared server. */
    skillCopies: join(shared, 'skill-copies'),
    /** On a server: its own copies of what users have in the database and the blob store. Safe to delete. */
    userFileCopies: join(cache, 'user-files'),
    /** On a server: what marketplaces list, for everyone who added them. Safe to delete. */
    catalogs: join(cache, 'marketplaces'),
    /** Tool caches that sandboxed commands may write. Safe to delete. */
    cache
  };
}

export type AppPaths = ReturnType<typeof appPaths>;
