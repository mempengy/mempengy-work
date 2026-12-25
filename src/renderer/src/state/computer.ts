import { signal } from '@preact/signals';
import { computerContract } from '../../../shared/computer';
import type { ComputerSessionState } from '../../../shared/computer';
import { contribClient, onContribEvent } from '../contrib-host/client';

/** The window's side of the computer feature in the main process. */
export const computerClient = contribClient(computerContract);

/** The chat that holds the computer, or null. */
export const computerSession = signal<ComputerSessionState | null>(null);

export function connectComputer() {
  const off = onContribEvent(computerContract, 'session', (state) => (computerSession.value = state));
  // A reload in the middle of a run finds out who holds the computer.
  if (window.pengy) {
    void computerClient.session().then((state) => (computerSession.value ??= state));
  }

  return off;
}
