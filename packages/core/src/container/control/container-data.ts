// `ContainerData`: what only containers ask, beside the core's and the features' data operations and in the same kind of table.
import { z } from 'zod';
import { read, write, type OperationTable } from '../../data/operation-table';
import { MAX_BYTES } from '../../skills-library';
import { currentOwnerId } from '../../ownership';
import type { Cipher } from '../../settings';
import type { ContainerData } from '../protocol';
import type { UserArchives } from './archives';
import type { UserDocuments } from './documents';
import type { SavedWorkStore } from './saved-work';
import { containerConnectors, containerProviders, containerSettings, openSettings } from './user-settings';

const id = z.string().min(1).max(200);
const part = z.strictObject({ part: z.string().min(1).max(191), bytes: z.number().int().nonnegative() });
const archive = z.custom<Uint8Array>((value) => value instanceof Uint8Array && value.byteLength <= MAX_BYTES);
const folder = z.string().min(1).max(191);
const savedWork = z.strictObject({
  folder,
  remoteUrl: z.string().max(10_000),
  branch: z.string().max(191),
  head: z.string().max(191),
  bundle: part,
  files: part
});

export const CONTAINER_OPERATIONS: OperationTable<ContainerData> = {
  'setup.read': read(z.tuple([])),
  // Base64 makes the archive a third longer on the wire.
  'setup.putSkill': write(z.tuple([id, archive]), 2 * MAX_BYTES),
  'setup.removeSkill': write(z.tuple([id])),
  'savedWork.list': read(z.tuple([id])),
  'savedWork.commit': write(z.tuple([id, savedWork])),
  'savedWork.clear': write(z.tuple([id, folder]))
};

export interface ContainerDataParts {
  documents: UserDocuments;
  archives: UserArchives;
  savedWork: SavedWorkStore;
  cipher: Cipher;
  /** The hosts served at the git address for this user. */
  gitHosts: (ownerId: string) => Promise<string[]>;
}

export function createContainerData({ documents, archives, savedWork, cipher, gitHosts }: ContainerDataParts): ContainerData {
  return {
    setup: {
      async read() {
        const files = await documents.read(currentOwnerId());
        const settings = openSettings(files, cipher);

        return {
          settings: containerSettings(files),
          providers: containerProviders(settings),
          connectors: containerConnectors(files),
          archives: await archives.list(),
          gitHosts: await gitHosts(currentOwnerId())
        };
      },
      putSkill: (name, bytes) => archives.put(currentOwnerId(), 'skill', name, bytes),
      removeSkill: (name) => archives.remove(currentOwnerId(), 'skill', name)
    },
    savedWork: {
      list: (projectId) => savedWork.list(projectId),
      commit: (projectId, work) => savedWork.commit(currentOwnerId(), projectId, work),
      clear: (projectId, saved) => savedWork.clear(projectId, saved)
    }
  };
}
