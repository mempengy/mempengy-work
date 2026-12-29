// Errors that cross the data interface keep their meaning: the ones the caller tells apart are made again on its side.
import type { StorageLimitCode } from '@mempengy/shared/storage-limits';
import { StorageLimitError } from '../blob-quota';
import { LeaseHeldError, LeaseLostError } from '../run-lease-context';
import type { WireError } from './wire';

/** A request the dispatcher will not run: unknown, malformed, too large, or of a version it does not speak. */
export class DataRequestError extends Error {
  override readonly name = 'DataRequestError';
}

export function describeError(error: unknown): WireError {
  if (error instanceof LeaseLostError) {
    return { name: error.name, message: error.message, details: { threadId: error.threadId } };
  }

  if (error instanceof LeaseHeldError) {
    return { name: error.name, message: error.message, details: { threadId: error.threadId, expiresAt: error.expiresAt } };
  }

  if (error instanceof StorageLimitError) {
    const { name, message, code, limitBytes, usedBytes } = error;

    return { name, message, details: { code, limitBytes, ...(usedBytes === undefined ? {} : { usedBytes }) } };
  }

  return error instanceof Error ? { name: error.name, message: error.message } : { name: 'Error', message: String(error) };
}

export function reviveError({ name, message, details }: WireError): Error {
  if (name === 'LeaseLostError') {
    return new LeaseLostError(String(details?.threadId));
  }

  if (name === 'LeaseHeldError') {
    return new LeaseHeldError(String(details?.threadId), Number(details?.expiresAt));
  }

  if (name === 'StorageLimitError') {
    const usedBytes = details?.usedBytes;

    return new StorageLimitError(
      details?.code as StorageLimitCode,
      message,
      Number(details?.limitBytes),
      usedBytes === undefined ? undefined : Number(usedBytes)
    );
  }

  if (name === 'DataRequestError') {
    return new DataRequestError(message);
  }

  const error = new Error(message);
  error.name = name;

  return error;
}
