import { signal } from '@preact/signals-react';
import { computerContract } from '@mempengy/shared/features/computer/common/rules';
import type { ComputerSessionState } from '@mempengy/shared/features/computer/common/rules';
import { contribClient, onContribEvent, renderSurface } from '@mempengy/feature-api/renderer';

/** The window's side of the computer feature in the main process (`placement: 'desktop'` routes locally automatically). */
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
