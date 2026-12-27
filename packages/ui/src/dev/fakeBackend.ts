// A stand-in for the Electron backend, so the UI runs in a plain browser tab (design work, previews). Never loaded inside Electron.
import type { Channel, IpcInvoke } from '@mempengy/shared/ipc';
import type { Answers } from './fake-answers';
import { chatAnswers } from './fake-chats';
import { extensionAnswers } from './fake-extensions';
import { fileAnswers } from './fake-files';
import { settingsAnswers } from './fake-settings';

// --- Backend: the Electron bridge, or an in-memory stand-in so the UI is usable in a plain browser tab. ---
const answers: Answers = { ...settingsAnswers, ...fileAnswers, ...extensionAnswers, ...chatAnswers };

/** Answers one call. A channel with no answer fails, so a missing one is seen instead of looking like an empty result. */
export async function fake<Name extends Channel>(ch: Name, args: Parameters<IpcInvoke[Name]>): Promise<Awaited<ReturnType<IpcInvoke[Name]>>> {
  const answer = answers[ch];
  if (!answer) {
    throw new Error(`The browser preview has no answer for "${ch}".`);
  }

  return await answer(...args);
}
