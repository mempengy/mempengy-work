/** The workers' one way into the window: a section in the Tasks list and a note in the header when one waits for the user. */
import { fillChatSlots } from '../../../src/renderer/src/chat-slots';
import { useWorkers, WorkersSection, WorkersWaiting } from './WorkersSection';

export function registerWorkers() {
  fillChatSlots({
    HeaderBadge: WorkersWaiting,
    tasks: {
      useCount: (threadId) => {
        const workers = useWorkers(threadId);

        return { total: workers.length, running: workers.filter((worker) => worker.status === 'running').length };
      },
      Section: WorkersSection
    }
  });
}
