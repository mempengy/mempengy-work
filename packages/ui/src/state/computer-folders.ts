import { signal } from '@preact/signals';
import { invokeAtPlace } from '../api';
import { placeOf } from './library';
import type { ComputerFolders } from '@mempengy/shared/ipc';

/** A folder being chosen on the person's computer: where to ask, and what to tell whoever is waiting. */
export interface ComputerFolderRequest {
  workspaceId: string;
  placeId: string | null;
  resolve: (folder: string | null) => void;
}

export const computerFolderRequest = signal<ComputerFolderRequest | null>(null);

/** Opens the folder browser for the computer that serves this workspace. Resolves to the folder, or null when it is closed. */
export function chooseComputerFolder(workspaceId: string): Promise<string | null> {
  return new Promise((resolve) => {
    computerFolderRequest.value?.resolve(null);
    computerFolderRequest.value = { workspaceId, placeId: placeOf(workspaceId) ?? null, resolve };
  });
}

export function closeComputerFolders(folder: string | null) {
  const request = computerFolderRequest.value;
  computerFolderRequest.value = null;
  request?.resolve(folder);
}

export const browseComputer = (request: ComputerFolderRequest, path?: string): Promise<ComputerFolders | null> =>
  invokeAtPlace(request.placeId, 'compute:folders', path, request.workspaceId);
