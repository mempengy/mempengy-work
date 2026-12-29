// What the visuals keep: the files of each thing shown in a chat. The bytes and the list of them are kept together.
import { read, write, type OperationTable } from '@mempengy/feature-api/main';
import { MAX_SHOWN_BYTES } from '@mempengy/shared/features/visuals/common/shown';
import { z } from 'zod';

export interface ShownFile {
  /** The name it is served under. */
  name: string;
  bytes: Uint8Array;
}

export interface ShownData {
  shown: {
    /** Keeps the files of one shown thing and gives its id. */
    add(threadId: string, files: ShownFile[]): Promise<string>;
    /** One file of a shown thing, or null. */
    file(id: string, name: string): Promise<Uint8Array | null>;
    list(): Promise<{ id: string; threadId: string }[]>;
    /** Forgets shown things and their files. */
    remove(ids: string[]): Promise<void>;
  };
}

const id = z.string().max(200);
const file = z.strictObject({ name: z.string().max(4096), bytes: z.instanceof(Uint8Array) });
const files = z
  .array(file)
  .max(1000)
  .refine((all) => all.reduce((total, one) => total + one.bytes.byteLength, 0) <= MAX_SHOWN_BYTES, 'The files are too large together');

export const visualsOperations: OperationTable<ShownData> = {
  // Base64 makes the files a third longer on the wire.
  'shown.add': write(z.tuple([id, files]), 40_000_000),
  'shown.file': read(z.tuple([id, z.string().max(4096)])),
  'shown.list': read(z.tuple([])),
  'shown.remove': write(z.tuple([z.array(id).max(1_000_000)]), 50_000_000)
};
