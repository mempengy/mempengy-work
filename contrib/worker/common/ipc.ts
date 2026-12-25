import { defineContract } from '../../../src/shared/contrib';
import type { WorkerInfo } from './types';

export interface WorkerApi {
  /** The background workers started from this chat, newest first. */
  list: (threadId: string) => WorkerInfo[];
}

export const workerContract = defineContract<WorkerApi>('worker');
