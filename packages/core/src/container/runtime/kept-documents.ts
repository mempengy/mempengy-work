// The features' own small files as the container has them: in memory, filled from the control plane, and what a feature's working half
// writes is sent back as the changes it made. Nothing is read from this machine's disk, which starts empty.
import { basename } from 'node:path';
import type { TextFiles } from '../../json-file';
import type { ContainerData, DocumentChange } from '../protocol';
import { changesBetween } from './document-changes';
import type { Outbox } from './outbox';

export class KeptDocuments implements TextFiles {
  private readonly current = new Map<string, string>();
  /** The changes of each file that have not arrived yet, the oldest first. */
  private readonly unsent = new Map<string, DocumentChange[][]>();

  constructor(
    private readonly controlData: ContainerData,
    private readonly outbox: Outbox,
    /** Whether the control plane keeps what is written to this file. Another is only held for as long as the container runs. */
    private readonly isKept: (name: string) => boolean
  ) {}

  read = (file: string): string | undefined => this.current.get(basename(file));

  write = (file: string, text: string): void => {
    const name = basename(file);
    const changes = this.isKept(name) ? changesBetween(this.current.get(name), text) : [];
    this.current.set(name, text);
    if (!changes.length) {
      return;
    }

    const waiting = this.unsent.get(name) ?? [];
    this.unsent.set(name, waiting);
    waiting.push(changes);
    this.outbox.put(name, async () => {
      while (waiting.length) {
        await this.controlData.setup.changeDocument(name, waiting[0]);
        waiting.shift();
      }
    });
  };

  /** Takes up what the control plane holds. A file with a change still to be sent keeps what it has until that has arrived. */
  apply(documents: Record<string, string>): void {
    for (const name of new Set([...this.current.keys(), ...Object.keys(documents)])) {
      if (!this.isKept(name) && !Object.hasOwn(documents, name)) {
        continue;
      }

      if (this.outbox.has(name)) {
        continue;
      }

      if (Object.hasOwn(documents, name)) {
        this.current.set(name, documents[name]);
      } else {
        this.current.delete(name);
      }
    }
  }
}
