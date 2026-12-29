import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { DISK_FILES, readJson, type TextFiles } from '@mempengy/feature-api/main';

interface Note {
  text: string;
  /** The user changed it since the agent was last told. */
  unseen: boolean;
}

/** One small file per chat in the feature's data folder. */
export class ScratchpadStore {
  constructor(
    private dir: () => string,
    /** Where the files are kept when that is not this machine's disk. A removed one is then written empty. */
    private files: TextFiles = DISK_FILES
  ) {}

  private file = (threadId: string) => join(this.dir(), `${encodeURIComponent(threadId)}.json`);
  /** The file may come from an imported export, so only what has the right shape is taken. */
  private get(threadId: string): Note {
    const note = readJson<Partial<Note> | null>(this.file(threadId), null, this.files.read);

    return { text: typeof note?.text === 'string' ? note.text : '', unseen: note?.unseen === true };
  }

  private put = (threadId: string, note: Note) => this.files.write(this.file(threadId), JSON.stringify(note));

  read = (threadId: string) => this.get(threadId).text;
  writeByUser = (threadId: string, text: string) => this.put(threadId, { text, unseen: true });
  writeByAgent = (threadId: string, text: string) => this.put(threadId, { text, unseen: false });

  /** True once after the user edited the note. */
  takeUserEdit(threadId: string): boolean {
    const note = this.get(threadId);
    if (note.unseen) {
      this.put(threadId, { ...note, unseen: false });
    }

    return note.unseen;
  }

  copy(from: string, to: string) {
    const { text } = this.get(from);
    if (text) {
      this.writeByAgent(to, text);
    }
  }

  remove = (threadId: string) => {
    if (this.files === DISK_FILES) {
      rmSync(this.file(threadId), { force: true });
    } else {
      this.files.write(this.file(threadId), '');
    }
  };
}
