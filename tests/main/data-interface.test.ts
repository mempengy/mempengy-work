// The machinery between a data client and its dispatcher, on a family made for the test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { createDataClient } from '@mempengy/core/data/client';
import { createDispatcher } from '@mempengy/core/data/dispatcher';
import { DataRequestError } from '@mempengy/core/data/errors';
import { createLoopbackData } from '@mempengy/core/data/loopback';
import { read, write, type OperationTable } from '@mempengy/core/data/operation-table';
import { DATA_INTERFACE_VERSION, decodeMessage, encodeMessage, type DataResponse } from '@mempengy/core/data/wire';
import { currentOwnerId, runAsOwner } from '@mempengy/core/ownership';
import { currentLease, LeaseLostError, runWithLease } from '@mempengy/core/run-lease-context';

interface NoteData {
  echo(value: unknown, note?: string): Promise<unknown>;
  save(text: string): Promise<{ owner: string; epoch: number | null }>;
  lose(threadId: string): Promise<void>;
}

interface Families {
  notes: NoteData;
}

const table: OperationTable<Families> = {
  'notes.echo': read(z.tuple([z.unknown(), z.string().optional()]) as never),
  'notes.save': write(z.tuple([z.string().max(10)]), 1000),
  'notes.lose': write(z.tuple([z.string()]))
};

const implementation: Families = {
  notes: {
    echo: async (value) => value,
    save: async () => ({ owner: currentOwnerId(), epoch: currentLease()?.epoch ?? null }),
    lose: async (threadId) => {
      throw new LeaseLostError(threadId);
    }
  }
};

const client = createLoopbackData(table, implementation);

test('values cross the interface as they are, bytes included', async () => {
  const value = { bytes: new Uint8Array([0, 1, 255]), list: [1, null, 'two'], nested: { $bytes: 'not bytes', $$other: true }, isNone: false };
  assert.deepEqual(await client.notes.echo(value), value);
  assert.deepEqual(await client.notes.echo('left out', undefined), 'left out');
});

test('a value that could not cross a network is refused before it is sent', async () => {
  for (const value of [new Map(), new Date(), () => 1, Number.NaN, [undefined]]) {
    await assert.rejects(client.notes.echo(value), TypeError);
  }
});

test('the owner and the lease of the caller reach the operation', async () => {
  const saved = await runAsOwner('mira', () => runWithLease({ threadId: 't1', epoch: 7 }, () => client.notes.save('hello')));
  assert.deepEqual(saved, { owner: 'mira', epoch: 7 });
  assert.deepEqual(await runAsOwner('mira', () => client.notes.save('hello')), { owner: 'mira', epoch: null });
});

test('an error the caller tells apart is the same error on its side', async () => {
  await assert.rejects(client.notes.lose('t1'), (error: unknown) => error instanceof LeaseLostError && error.threadId === 't1');
});

test('malformed, oversized and unknown requests are refused', async () => {
  await assert.rejects(client.notes.save('far too long for this'), DataRequestError);
  await assert.rejects(client.notes.save(3 as never), DataRequestError);
  await assert.rejects(client.notes.save('x'.repeat(2000)), DataRequestError);

  const dispatch = createDispatcher(table, implementation);
  const writeId = '8a0c5e0e-59f5-4b8f-9c1a-5f4b1e9a2c11';
  const answer = async (request: string) => decodeMessage(await dispatch(request, { ownerId: 'mira' })) as DataResponse;
  const base = { version: DATA_INTERFACE_VERSION, operation: 'notes.save', args: ['a'], writeId };
  const accepted = await answer(encodeMessage(base));
  assert.equal(accepted.isOk, true);
  const refused = [
    'not json',
    '{}',
    encodeMessage({ ...base, version: DATA_INTERFACE_VERSION + 1 }),
    encodeMessage({ ...base, operation: 'notes.sql' }),
    encodeMessage({ ...base, operation: 'constructor' }),
    encodeMessage({ ...base, writeId: undefined }),
    encodeMessage({ ...base, operation: 'notes.echo' }),
    encodeMessage({ ...base, ownerId: 'other' } as never),
    'x'.repeat(2_000_000)
  ];
  for (const request of refused) {
    const response = await answer(request);
    assert.equal(!response.isOk && response.error.name, 'DataRequestError', request.slice(0, 80));
  }
});

test('the dispatcher runs a request without the lease it happens to be called under', async () => {
  const dispatch = createDispatcher(table, implementation);
  const wrapped = createDataClient(table, (request) => runWithLease({ threadId: 't9', epoch: 1 }, () => dispatch(request, { ownerId: 'mira' })));
  assert.deepEqual(await wrapped.notes.save('a'), { owner: 'mira', epoch: null });
});
