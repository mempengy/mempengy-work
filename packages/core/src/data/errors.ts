// Errors that cross the data interface keep their meaning: the ones the caller tells apart are made again on its side.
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

  return error instanceof Error ? { name: error.name, message: error.message } : { name: 'Error', message: String(error) };
}

export function reviveError({ name, message, details }: WireError): Error {
  if (name === 'LeaseLostError') {
    return new LeaseLostError(String(details?.threadId));
  }

  if (name === 'LeaseHeldError') {
    return new LeaseHeldError(String(details?.threadId), Number(details?.expiresAt));
  }

  if (name === 'DataRequestError') {
    return new DataRequestError(message);
  }

  const error = new Error(message);
  error.name = name;

  return error;
}
