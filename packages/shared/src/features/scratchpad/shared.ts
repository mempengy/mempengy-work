/**
 * The reference feature: a note per chat that the user and the agent both edit. It is off until switched on in Settings,
 * and uses each extension point once, so copy this folder to start a new one.
 */
import { defineContract, type FeatureManifest } from '../../feature-api/contract';

export interface ScratchpadApi {
  isEnabled: () => boolean;
  setEnabled: (on: boolean) => void;
  read: (threadId: string) => string;
  write: (threadId: string, text: string) => void;
}

export interface ScratchpadEvents {
  /** The agent rewrote a chat's note. `threadId` is the chat that owns it. */
  changed: { threadId: string; text: string };
}

export const scratchpadContract = defineContract<ScratchpadApi, ScratchpadEvents>('scratchpad', {
  placement: {
    isEnabled: 'control',
    setEnabled: 'control',
    read: 'control',
    write: 'control'
  },
  scoped: { read: [0], write: [0] },
  chats: { read: [0], write: [0] },
  events: { changed: (note, scope) => ({ ...note, threadId: scope(note.threadId) }) }
});

export const scratchpad: FeatureManifest = {
  id: 'scratchpad',
  ipc: scratchpadContract,
  tools: {
    scratchpad_read: { effect: 'internal', limits: { repeat: 'guard', rereadable: true } },
    scratchpad_write: { effect: 'internal', limits: { repeat: 'guard', changes: true } }
  },
  toolGroups: {
    scratchpad: { summary: 'a short note about this chat that you and the user both edit', tools: ['scratchpad_read', 'scratchpad_write'] }
  }
};
