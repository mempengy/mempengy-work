import { defineContract } from '../../../feature-api/contract';
import type { WorkerInfo } from './types';

export interface WorkerApi {
  /** The background workers started from this chat, newest first. */
  list: (threadId: string) => WorkerInfo[];
}

export const workerContract = defineContract<WorkerApi>('worker', {
  placement: {
    list: 'container'
  },
  scoped: { list: [0] },
  chats: { list: [0] },
  results: { list: (workers, scope) => workers.map((worker) => ({ ...worker, threadId: scope(worker.threadId) })) }
});
