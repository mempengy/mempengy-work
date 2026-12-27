import { signal } from '@preact/signals';
import { computerContract } from '../common/rules';
import type { ComputerSessionState } from '../common/rules';
import { contribClient, onContribEvent, renderSurface } from '../../../src/feature-api/renderer';

/** The window's side of the computer feature in the main process. */
export const computerClient = contribClient(computerContract);

/** The chat that holds the computer, or null. */
export const computerSession = signal<ComputerSessionState | null>(null);

export function connectComputer() {
  const off = onContribEvent(computerContract, 'session', (state) => (computerSession.value = state));
  // A reload in the middle of a run finds out who holds the computer.
  if (renderSurface() === 'electron') {
    void computerClient.session().then((state) => (computerSession.value ??= state));
  }

  return off;
}
