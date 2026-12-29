// The side that does not have the data: each method of a family encodes its call and hands it to a transport. It is generated from the
// table, so it cannot miss an operation.
import { randomUUID } from 'node:crypto';
import { currentLease } from '../run-lease-context';
import { reviveError } from './errors';
import type { DataOperation, OperationTable } from './operation-table';
import { DATA_INTERFACE_VERSION, decodeMessage, encodeMessage, type DataResponse } from './wire';

/** Carries an encoded request to the dispatcher and brings its answer back. */
export type DataTransport = (request: string) => Promise<string>;

export function createDataClient<Families>(table: OperationTable<Families>, transport: DataTransport): Families {
  const client: Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>> = {};
  for (const [name, { kind }] of Object.entries(table as unknown as Record<string, DataOperation>)) {
    const [family, method] = name.split('.');
    (client[family] ??= {})[method] = async (...args: unknown[]) => {
      // A trailing argument left out is left out on the wire: JSON would make `null` of it.
      const sent = [...args];
      while (sent.length && sent[sent.length - 1] === undefined) {
        sent.pop();
      }

      const lease = currentLease();
      const request = encodeMessage({
        version: DATA_INTERFACE_VERSION,
        operation: name,
        args: sent,
        ...(kind === 'write' ? { writeId: randomUUID() } : {}),
        ...(lease ? { lease: { threadId: lease.threadId, epoch: lease.epoch } } : {})
      });
      const response = decodeMessage(await transport(request)) as DataResponse;
      if (!response.isOk) {
        throw reviveError(response.error);
      }

      return response.value;
    };
  }

  return client as Families;
}
