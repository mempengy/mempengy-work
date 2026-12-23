import { signal } from '@preact/signals';
import { api } from '@/api';
import type { ComputerSessionState } from '../../../shared/computer';

/** The chat that holds the computer, or null. */
export const computerSession = signal<ComputerSessionState | null>(null);

export function connectComputer() {
  const off = window.pengy?.on('computer:session', (state) => (computerSession.value = state));
  // A reload in the middle of a run finds out who holds the computer.
  if (window.pengy) {
    void api.computer.session().then((state) => (computerSession.value ??= state));
  }

  return off;
}
