// The operations only containers ask (`ContainerData`), named once like the core's own. Both sides of the contract import this: the
// control plane checks a request against it and the container builds its client from it.
import { z } from 'zod';
import { read, write, type OperationTable } from '../data/operation-table';
import { SAVED_PART_NAME, type ContainerData } from './protocol';

/** A skill folder is text and small assets: far above any that is made. */
const ARCHIVE_LENGTH = 30_000_000;

const id = z.string().min(1).max(200);
/** A skill's folder name: never a path. */
const skillName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/);
const folder = z.string().min(1).max(1000);
const part = z.strictObject({ part: z.string().regex(SAVED_PART_NAME), bytes: z.number().int().nonnegative() });
const bytes = z.custom<Uint8Array>((value) => value instanceof Uint8Array);
const savedWork = z.strictObject({
  folder,
  remoteUrl: z.string().max(10_000),
  branch: z.string().max(1000),
  head: z.string().max(100),
  bundle: part,
  files: part
});

export const CONTAINER_OPERATIONS: OperationTable<ContainerData> = {
  'setup.read': read(z.tuple([])),
  'setup.putSkill': write(z.tuple([skillName, bytes]), ARCHIVE_LENGTH),
  'setup.removeSkill': write(z.tuple([skillName])),
  'savedWork.list': read(z.tuple([id])),
  'savedWork.commit': write(z.tuple([id, savedWork])),
  'savedWork.clear': write(z.tuple([id, folder]))
};
