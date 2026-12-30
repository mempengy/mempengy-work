// The side that has the data: takes an encoded request and the context it came with, checks it against the table and runs it. Whose data
// it is comes from the context, never from the request.
import { z } from 'zod';
import { runAsOwner } from '../ownership';
import { runWithoutLease, runWithLease, type RunLease } from '../run-lease-context';
import { DataRequestError, describeError } from './errors';
import type { DataOperation, DataOperationKind, OperationTable } from './operation-table';
import { DATA_INTERFACE_VERSION, decodeMessage, encodeMessage } from './wire';

/** Who a request is from, as the connection it arrived on says. */
export interface DataContext {
  ownerId: string;
  lease?: RunLease;
}

export type DataDispatcher = (request: string, context: DataContext) => Promise<string>;

const envelope = z.strictObject({
  version: z.literal(DATA_INTERFACE_VERSION),
  operation: z.string().max(200),
  args: z.array(z.unknown()).max(20),
  writeId: z.uuid().optional(),
  lease: z.strictObject({ threadId: z.string().min(1).max(200), epoch: z.number().int().nonnegative() }).optional()
});

/** A request that was checked against the table and can be run. */
export interface PreparedOperation {
  name: string;
  kind: DataOperationKind;
  writeId?: string;
  lease?: RunLease;
  /** Runs it for whoever the context names, throwing what it throws. */
  run(context: DataContext): Promise<unknown>;
}

/** Checks an encoded request against the table. Throws `DataRequestError` for one that will not be run. */
export type OperationReader = (request: string) => PreparedOperation;

export function createOperationReader<Families>(table: OperationTable<Families>, implementation: Families): OperationReader {
  const operations = table as unknown as Record<string, DataOperation>;
  const longest = Math.max(0, ...Object.values(operations).map((operation) => operation.maxLength));

  return (request) => {
    if (request.length > longest) {
      throw new DataRequestError('The request is too large');
    }

    let decoded: unknown;
    try {
      decoded = decodeMessage(request);
    } catch {
      throw new DataRequestError('The request cannot be read');
    }

    const parsed = envelope.safeParse(decoded);
    if (!parsed.success) {
      throw new DataRequestError('The request is malformed');
    }

    const { operation: name, args, writeId, lease } = parsed.data;
    const operation = Object.hasOwn(operations, name) ? operations[name] : undefined;
    if (!operation) {
      throw new DataRequestError(`There is no operation ${name}`);
    }

    if (request.length > operation.maxLength) {
      throw new DataRequestError(`The request for ${name} is too large`);
    }

    if ((operation.kind === 'write') !== (writeId !== undefined)) {
      throw new DataRequestError(`A write ID goes with a write, and only with one: ${name} is a ${operation.kind}`);
    }

    const checked = operation.args.safeParse(args);
    if (!checked.success) {
      throw new DataRequestError(`Wrong arguments for ${name}: ${z.prettifyError(checked.error)}`);
    }

    const [family, method] = name.split('.');
    const target = (implementation as Record<string, Record<string, (...values: unknown[]) => Promise<unknown>>>)[family];
    const call = () => target[method](...(checked.data as unknown[]));

    return {
      name,
      kind: operation.kind,
      writeId,
      lease,
      // The caller supplies trusted context: container operations use their own lease fence instead of the request's run lease.
      run: (context) => runAsOwner(context.ownerId, () => (context.lease ? runWithLease(context.lease, call) : runWithoutLease(call)))
    };
  };
}

export const encodeAnswer = (value: unknown): string => encodeMessage(value === undefined ? { isOk: true } : { isOk: true, value });

export const encodeFailure = (error: unknown): string => encodeMessage({ isOk: false, error: describeError(error) });

export function createDispatcher<Families>(table: OperationTable<Families>, implementation: Families): DataDispatcher {
  const readRequest = createOperationReader(table, implementation);

  return async (request, context) => {
    try {
      const operation = readRequest(request);

      return encodeAnswer(await operation.run({ ...context, lease: operation.lease }));
    } catch (error) {
      return encodeFailure(error);
    }
  };
}
