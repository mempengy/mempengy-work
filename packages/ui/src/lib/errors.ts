import { errorMessage } from '@mempengy/shared/errors';

/** An error from a call to the main process, without Electron's "Error invoking remote method 'x': Error:" prefix. */
export const ipcErrorMessage = (e: unknown): string => errorMessage(e).replace(/^Error invoking remote method '[^']+': (?:[A-Za-z]+Error: )?/, '');
