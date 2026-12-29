// The files-based stores (settings, keys, connectors, feature settings) work on a folder of the user's here: a copy of their documents,
// filled before a call and written back after it. The rows stay the only place the documents are kept.
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isRecord } from '@mempengy/shared/guards';
import { readText, writeAtomic, type TextFiles } from '../../json-file';
import type { UserDocuments } from './documents';

const parsed = (text: string | undefined): unknown => {
  try {
    return text === undefined ? {} : (JSON.parse(text) as unknown);
  } catch {
    return undefined;
  }
};

/** What was changed from `base` to `mine`, made on `theirs`: another server may have changed something else in the meantime. */
function mergeObjects(base: Record<string, unknown>, mine: Record<string, unknown>, theirs: Record<string, unknown>): Record<string, unknown> {
  const merged = { ...theirs };
  for (const key of new Set([...Object.keys(base), ...Object.keys(mine)])) {
    const [before, after] = [base[key], mine[key]];
    if (isDeepStrictEqual(before, after)) {
      continue;
    }

    if (!(key in mine)) {
      delete merged[key];
    } else {
      const theirValue = merged[key];
      merged[key] = isRecord(before) && isRecord(after) && isRecord(theirValue) ? mergeObjects(before, after, theirValue) : after;
    }
  }

  return merged;
}

/** A document that is not a JSON object (a sealed one, say) is replaced whole. */
function mergeDocument(base: string | undefined, mine: string, theirs: string | undefined): string {
  if (theirs === base || theirs === undefined) {
    return mine;
  }

  const [before, after, current] = [parsed(base), parsed(mine), parsed(theirs)];

  return isRecord(before) && isRecord(after) && isRecord(current) ? JSON.stringify(mergeObjects(before, after, current), null, 2) : mine;
}

export class UserFolder {
  /** Each document as the folder and the rows last agreed on it. */
  private readonly agreed = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly documents: UserDocuments,
    private readonly ownerId: string,
    readonly dir: string
  ) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  /** The folder as stores that name their documents by another folder see it. */
  readonly files: TextFiles = {
    read: (file) => readText(join(this.dir, basename(file))),
    write: (file, text) => writeAtomic(join(this.dir, basename(file)), text, 0o600)
  };

  private inTurn<Result>(work: () => Promise<Result>): Promise<Result> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);

    return next;
  }

  private changes(): Map<string, string> {
    const changed = new Map<string, string>();
    for (const name of readdirSync(this.dir).filter((entry) => entry.endsWith('.json'))) {
      const text = readFileSync(join(this.dir, name), 'utf8');
      if (text !== this.agreed.get(name)) {
        changed.set(name, text);
      }
    }

    return changed;
  }

  private take(name: string, text: string): void {
    this.agreed.set(name, text);
    writeAtomic(join(this.dir, name), text, 0o600);
  }

  private async save(): Promise<void> {
    const changed = this.changes();
    if (!changed.size) {
      return;
    }

    const saved = await this.documents.update(this.ownerId, (files) => {
      const written = new Map<string, string>();
      for (const [name, mine] of changed) {
        const text = mergeDocument(this.agreed.get(name), mine, files.read(name));
        files.write(name, text);
        written.set(name, text);
      }

      return written;
    });
    saved.forEach((text, name) => this.take(name, text));
  }

  /** Saves what the stores wrote since the folder was filled. */
  persist(): Promise<void> {
    return this.inTurn(() => this.save());
  }

  /** Brings the folder up to the rows, keeping and saving first what was written here and not yet saved. */
  hydrate(): Promise<void> {
    return this.inTurn(async () => {
      await this.save();
      for (const [name, text] of await this.documents.all(this.ownerId)) {
        if (this.agreed.get(name) !== text) {
          this.take(name, text);
        }
      }
    });
  }
}
