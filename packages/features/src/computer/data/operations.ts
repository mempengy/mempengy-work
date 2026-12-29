// What the computer feature keeps: what the user allowed each chat.
import { read, write, type OperationTable } from '@mempengy/feature-api/main';
import { z } from 'zod';

export interface ChatGrant {
  threadId: string;
  /** Whether the chat may use the computer for good. */
  isAllowed: boolean;
  /** The high-risk apps it was allowed. */
  apps: string[];
}

export interface ComputerData {
  access: {
    list(): Promise<ChatGrant[]>;
    allow(threadId: string): Promise<void>;
    /** Adds to the apps the chat was allowed. */
    allowApps(threadId: string, apps: string[]): Promise<void>;
    forget(threadIds: string[]): Promise<void>;
  };
}

const id = z.string().max(200);

export const computerOperations: OperationTable<ComputerData> = {
  'access.list': read(z.tuple([])),
  'access.allow': write(z.tuple([id])),
  'access.allowApps': write(z.tuple([id, z.array(z.string().max(4096)).max(10_000)]), 50_000_000),
  'access.forget': write(z.tuple([z.array(id).max(1_000_000)]), 50_000_000)
};
