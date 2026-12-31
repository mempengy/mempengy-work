import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

/** A file's text, or undefined when it is missing. */
export const readText = (file: string): string | undefined => (existsSync(file) ? readFileSync(file, 'utf8') : undefined);

/** Where small files are kept: on this machine's disk, or elsewhere for a server that keeps them in its database. */
export interface TextFiles {
  read(file: string): string | undefined;
  write(file: string, text: string, mode?: number): void;
  /** Called when the backing store updates this file externally (for example, from the control plane). */
  watch?(file: string, listener: () => void): () => void;
}

/** The JSON in a file, or the fallback when the file is missing or unreadable. */
export function readJson<Value>(file: string, fallback: Value, read: TextFiles['read'] = readText): Value {
  try {
    const text = read(file);

    return text === undefined ? fallback : (JSON.parse(text) as Value);
  } catch {
    return fallback;
  }
}

/** Write a file so a crash halfway leaves the old one intact: write beside it, then rename over it. */
export function writeAtomic(file: string, text: string, mode?: number) {
  const temporaryFile = `${file}.tmp`;
  writeFileSync(temporaryFile, text, { mode });
  renameSync(temporaryFile, file);
}

/** Write JSON atomically. `pretty` indents it for files people may open; `mode: 0o600` for files that may hold secrets. */
export function writeJson(file: string, content: unknown, opts: { pretty?: boolean; mode?: number } = {}) {
  writeAtomic(file, JSON.stringify(content, null, opts.pretty ? 2 : undefined), opts.mode);
}

export const DISK_FILES: TextFiles = { read: readText, write: writeAtomic };
