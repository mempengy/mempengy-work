// What the worker feature keeps: each worker's chat, the worktree it works in and how it ended.
import { read, write, type OperationTable } from '@mempengy/feature-api/main';
import type { WorkerStatus } from '@mempengy/shared/features/worker/common/types';
import { z } from 'zod';

export interface WorkerRow {
  threadId: string;
  parentThreadId: string;
  name: string;
  branch: string;
  path: string;
  baseCommit: string;
  status: WorkerStatus;
  summary: string;
  createdAt: number;
}

export interface KeptWorker extends WorkerRow {
  /** Whether the parent was told how it ended: 0 or 1. */
  notified: number;
}

export interface WorkerChange {
  status?: WorkerStatus;
  summary?: string;
  notified?: number;
}

export interface WorkerData {
  workers: {
    list(): Promise<KeptWorker[]>;
    register(worker: KeptWorker): Promise<void>;
    change(threadId: string, change: WorkerChange): Promise<void>;
    /** Marks as interrupted those of the chats that are still recorded as running. */
    interrupt(threadIds: string[]): Promise<void>;
    markTold(threadIds: string[]): Promise<void>;
    /** Drops the chat's own record and those of its workers. */
    forget(threadId: string): Promise<void>;
  };
}

const id = z.string().max(200);
const ids = z.array(id).max(1_000_000);
const status = z.enum(['running', 'done', 'failed', 'stopped', 'interrupted', 'merged', 'discarded']);
const text = z.string().max(1_000_000);
const notified = z.union([z.literal(0), z.literal(1)]);

const worker = z.strictObject({
  threadId: id,
  parentThreadId: id,
  name: text,
  branch: text,
  path: text,
  baseCommit: id,
  status,
  summary: text,
  createdAt: z.number().int(),
  notified
});

export const workerOperations: OperationTable<WorkerData> = {
  'workers.list': read(z.tuple([])),
  'workers.register': write(z.tuple([worker]), 10_000_000),
  'workers.change': write(z.tuple([id, z.strictObject({ status: status.optional(), summary: text.optional(), notified: notified.optional() })]), 5_000_000),
  'workers.interrupt': write(z.tuple([ids]), 50_000_000),
  'workers.markTold': write(z.tuple([ids]), 50_000_000),
  'workers.forget': write(z.tuple([id]))
};
