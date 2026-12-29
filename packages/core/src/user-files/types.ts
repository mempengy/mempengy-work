/** Joins two versions of a text that were both made from `base`. */
export type JoinTexts = (versions: { base: string | undefined; mine: string; theirs: string }) => string;

export interface TextFileOptions {
  /** How two servers' changes to this file become one. Left out, JSON is joined field by field. */
  join?: JoinTexts;
  /** It may hold a key or a token: on a disk only its owner may read it, and a database gets it encrypted where the server can. */
  isPrivate?: boolean;
}

/** One small file of a user's. Reading and writing it never wait; `keepDuring` tells when what was written is kept. */
export interface TextFile {
  read(): string | undefined;
  write(content: string): void;
  remove(): void;
}

/** A user's small files, by name: `settings.json`, `contrib/huddle.json`. */
export interface UserTexts {
  file(name: string, options?: TextFileOptions): TextFile;
}

/**
 * A user's folders, by name: `skills/review-notes`. Each is a real folder at `root/<name>` that whoever owns it reads and changes as any
 * other; `saved` and `removed` say that it did. The promise fails when it could not be kept, and the folder is then as it was before.
 */
export interface UserFolders {
  readonly root: string;
  saved(name: string): Promise<void>;
  removed(name: string): Promise<void>;
}

/** What a user keeps besides chats. On the desktop these are files; on a server they are in its database and blob store (docs/user-files.md). */
export interface UserFiles {
  /** False where the files are on this machine's disk only, and nothing else changes them. */
  readonly isInDatabase: boolean;
  texts: UserTexts;
  folders: UserFolders;
  /** Does the work, then waits until what was written meanwhile is kept. Fails when some of it could not be. */
  keepDuring<Result>(work: () => Result | Promise<Result>): Result | Promise<Result>;
  /** Waits for what was written so far, kept or not. */
  settled(): Promise<void>;
  /** Reads what other servers changed. The listeners of `onChanged` hear of it before this resolves. */
  refresh(): Promise<void>;
  /** Names of files and folders that are different now, and not by this server's own writing. */
  onChanged(listener: (names: string[]) => void): () => void;
}
