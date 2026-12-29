import type { AppDb } from '../domains';
import { runAsOwner } from '../ownership';
import type { Cipher } from '../settings/secrets';
import { joinJson } from './join-texts';
import type { TextFile, TextFileOptions, UserTexts } from './types';

/** Stands before a text that the server encrypted. No text of ours begins so. */
const SEALED = 'sealed:';
/** Each turn means another server saved the same file in between, so a few are plenty. */
const MAX_ATTEMPTS = 20;

interface HeldText {
  /** What readers get. Differs from `saved` while a save is under way. */
  content: string | undefined;
  /** What the database holds, as far as this server knows. */
  saved: string | undefined;
  /** 0 when the database has no row. */
  revision: number;
}

export interface DatabaseTextsOptions {
  db: AppDb;
  ownerId: string;
  cipher: Cipher;
  /** This server's own change is in the database. */
  onSaved(): void;
}

/**
 * A user's small files as rows, held in memory so that reading them does not wait. A save names the revision it was made from: when
 * another server saved in between, the two are joined, so neither server's change is lost.
 */
export class DatabaseTexts implements UserTexts {
  private readonly held = new Map<string, HeldText>();
  private readonly optionsOf = new Map<string, TextFileOptions>();

  constructor(private readonly options: DatabaseTextsOptions) {}

  file(name: string, options: TextFileOptions = {}): TextFile {
    this.optionsOf.set(name, options);

    return {
      read: () => this.held.get(name)?.content,
      write: (content) => this.change(name, content),
      remove: () => this.change(name, undefined)
    };
  }

  /** Set by who owns this: takes the name of a file that has to be saved. */
  onWritten: (name: string) => void = () => undefined;

  private change(name: string, content: string | undefined): void {
    const text = this.held.get(name) ?? { content: undefined, saved: undefined, revision: 0 };
    if (text.content === content) {
      return;
    }

    text.content = content;
    this.held.set(name, text);
    this.onWritten(name);
  }

  /** Reads every file again and gives the names of those that differ. One that is being saved is left: its save joins the two. */
  async refresh(): Promise<string[]> {
    const rows = await this.asOwner(() => this.options.db.selectFrom('user_texts').select(['name', 'content', 'revision']).execute());
    const changed: string[] = [];
    const take = (name: string, content: string | undefined, revision: number) => {
      const text = this.held.get(name);
      if (text && (text.content !== text.saved || text.revision === revision)) {
        return;
      }

      this.held.set(name, { content, saved: content, revision });
      if (text?.content !== content) {
        changed.push(name);
      }
    };

    for (const { name, content, revision } of rows) {
      take(name, this.unseal(name, content), Number(revision));
    }

    const present = new Set(rows.map((row) => row.name));
    for (const name of [...this.held.keys()].filter((held) => !present.has(held))) {
      take(name, undefined, 0);
    }

    return changed;
  }

  /** Saves what a file holds now. Gives true when what another server saved was joined into it. */
  async save(name: string): Promise<boolean> {
    const text = this.held.get(name);
    if (!text) {
      return false;
    }

    let isJoined = false;
    for (let attempt = 0; attempt < MAX_ATTEMPTS && text.content !== text.saved; attempt++) {
      const { content } = text;
      if (await this.store(name, content, text.revision)) {
        text.saved = content;
        text.revision = content === undefined ? 0 : text.revision + 1;
        this.options.onSaved();
      } else {
        await this.joinSaved(name, text);
        isJoined = true;
      }
    }

    if (text.content !== text.saved) {
      throw new Error(`Could not save ${name}: other servers keep changing it.`);
    }

    return isJoined;
  }

  /** Puts back what was last saved, after a save that failed. */
  revert(name: string): void {
    const text = this.held.get(name);
    if (text) {
      text.content = text.saved;
    }
  }

  /** Whether the row was still the one this server knew, and is now the new one. */
  private async store(name: string, content: string | undefined, revision: number): Promise<boolean> {
    const { db, ownerId } = this.options;

    return this.asOwner(async () => {
      if (content === undefined) {
        const { numDeletedRows } = await db.deleteFrom('user_texts').where('name', '=', name).where('revision', '=', revision).executeTakeFirst();

        return revision === 0 || numDeletedRows > 0n;
      }

      const values = { content: this.seal(name, content), revision: revision + 1, updated_at: Date.now() };
      if (revision > 0) {
        const { numUpdatedRows } = await db.updateTable('user_texts').set(values).where('name', '=', name).where('revision', '=', revision).executeTakeFirst();

        return numUpdatedRows > 0n;
      }

      const { numInsertedOrUpdatedRows } = await db
        .insertInto('user_texts')
        .values({ owner_id: ownerId, name, ...values })
        .onConflict((conflict) => conflict.columns(['owner_id', 'name']).doNothing())
        .executeTakeFirst();

      return (numInsertedOrUpdatedRows ?? 0n) > 0n;
    });
  }

  private async joinSaved(name: string, text: HeldText): Promise<void> {
    const row = await this.asOwner(() => this.options.db.selectFrom('user_texts').select(['content', 'revision']).where('name', '=', name).executeTakeFirst());
    const theirs = row && this.unseal(name, row.content);
    if (theirs !== undefined && text.content !== undefined) {
      const join = this.optionsOf.get(name)?.join ?? joinJson;
      text.content = join({ base: text.saved, mine: text.content, theirs });
    }

    text.saved = theirs;
    text.revision = Number(row?.revision ?? 0);
  }

  private seal(name: string, content: string): string {
    const { cipher } = this.options;

    return this.optionsOf.get(name)?.isPrivate && cipher.available() ? `${SEALED}${cipher.encrypt(content)}` : content;
  }

  private unseal(name: string, content: string): string | undefined {
    if (!content.startsWith(SEALED)) {
      return content;
    }

    try {
      return this.options.cipher.decrypt(content.slice(SEALED.length));
    } catch {
      console.warn(`[user files] Could not decrypt ${name}: was the server's secret key changed?`);

      return undefined;
    }
  }

  private asOwner<Result>(work: () => Promise<Result>): Promise<Result> {
    return runAsOwner(this.options.ownerId, work);
  }
}
