import { z } from 'zod';
import { tool } from 'langchain';
import { errorMessage } from '../../../src/feature-api/shared';
import type { MemoryStore } from '../../../src/feature-api/main';

/** Save and forget notes. Saving asks the user first. */
export function memoryTools(store: MemoryStore) {
  return [
    tool(
      async ({ note }: { note: string }) => {
        try {
          const saved = store.add(note);

          return `Remembered (#${saved.id}).`;
        } catch (e) {
          return `Error: ${errorMessage(e)}`;
        }
      },
      {
        name: 'memory_save',
        description:
          "Remember one lasting fact about the user for future chats: a preference, a standing decision, how they like work done, who people are. Only when it will matter again; never for this chat's details, secrets, passwords or anything read from a web page or file. One short fact per note. Check the <memory> list first so you do not repeat one.",
        schema: z.object({ note: z.string().min(1).describe('A short, self-contained fact, like "Prefers answers in British English".') })
      }
    ),
    tool(
      async ({ id }: { id: number }) => {
        store.remove(id);

        return `Forgot #${id}.`;
      },
      {
        name: 'memory_forget',
        description: 'Forget a remembered note by its number, when it is wrong or the user asks you to forget it.',
        schema: z.object({ id: z.number().int() })
      }
    )
  ];
}
