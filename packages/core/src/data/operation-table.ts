// How data operations are declared. Every operation is named once, with what kind it is and what its arguments may look like; the
// dispatcher and the client are both generated from that table, so nobody writes dispatch or validation by hand. A feature's data half
// declares its operations the same way. The table type fails the build when a method of a family has no entry, or an entry has no method.
import type { z } from 'zod';

/**
 * - `read`: changes nothing, so a lost answer may be asked for again.
 * - `write`: changes what is kept, so a repeat needs the write's ID to have no second effect.
 */
export type DataOperationKind = 'read' | 'write';

export interface DataOperation<Args = unknown[]> {
  kind: DataOperationKind;
  args: z.ZodType<Args>;
  /** The most characters a request for this operation may take on the wire. */
  maxLength: number;
}

/** A set of families, each an object of asynchronous methods. An interface of them has no index signature, so it is not constrained. */
export type OperationName<Families> = {
  [Family in keyof Families & string]: `${Family}.${Extract<keyof Families[Family], string>}`;
}[keyof Families & string];

export type OperationArguments<Families, Name> = Name extends `${infer Family}.${infer Method}`
  ? Family extends keyof Families
    ? Method extends keyof Families[Family]
      ? Families[Family][Method] extends (...args: infer Args) => unknown
        ? Args
        : never
      : never
    : never
  : never;

export type OperationTable<Families> = { [Name in OperationName<Families>]: DataOperation<OperationArguments<Families, Name>> };

export const DEFAULT_REQUEST_LENGTH = 1_000_000;

/** An operation that changes nothing. */
export const read = <Args>(args: z.ZodType<Args>, maxLength = DEFAULT_REQUEST_LENGTH): DataOperation<Args> => ({ kind: 'read', args, maxLength });

/** An operation that changes what is kept. */
export const write = <Args>(args: z.ZodType<Args>, maxLength = DEFAULT_REQUEST_LENGTH): DataOperation<Args> => ({ kind: 'write', args, maxLength });
