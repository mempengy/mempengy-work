import { signal } from '@preact/signals';
import { api } from '@/api';
import type { ComputerSessionState } from '../../../shared/computer';

/** The chat that holds the computer, or null. */
export const computerSession = signal<ComputerSessionState | null>(null);

/** The last frame streamed of each chat's window, so it stays in the chat after the stream stops. Gone on reload. */
export const lastFrames = signal<Record<string, string>>({});

export const frameKey = (threadId: string, windowId: number) => `${threadId}\0${windowId}`;

export function connectComputer() {
  const off = window.pengy?.on('computer:session', (state) => (computerSession.value = state));
  // A reload in the middle of a run finds out who holds the computer.
  if (window.pengy) {
    void api.computer.session().then((state) => (computerSession.value ??= state));
  }

  return off;
}
