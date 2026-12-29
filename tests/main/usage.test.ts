import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '../support/db-fixture';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HumanMessage } from '@langchain/core/messages';
import { migrateDatabase } from '../support/db-fixture';
import { wrapTestDb } from '../support/db-fixture';
import { createUsageRecorder } from '@mempengy/core/usage';
import { DatabaseUsage } from '@mempengy/core/data/database/usage';
import { ProviderRegistry, createBuiltinProviders } from '@mempengy/core/agent/providers';
import { Settings, type Cipher } from '@mempengy/core/settings';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';

const store = () => {
  const db = createTestDb();
  migrateDatabase(db);

  return new DatabaseUsage(wrapTestDb(db));
};

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const call = { threadId: 't1', provider: 'anthropic', model: 'm', input: 100, output: 10, cacheRead: 60, cacheWrite: 5, reported: true };

test('calls are summed by local day, with cached tokens taken out of input', async () => {
  const usage = store();
  const now = new Date(2026, 2, 10, 12);
  await usage.record(call, new Date(2026, 2, 10, 0, 1).getTime());
  await usage.record(call, new Date(2026, 2, 10, 23, 59).getTime());
  await usage.record({ ...call, model: 'other', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reported: false }, new Date(2026, 2, 9, 23, 59).getTime());
  await usage.record(call, new Date(2026, 2, 3, 23, 59).getTime()); // the day before the range
  const summary = await usage.daily(7, { timeZone, now: now.getTime() });
  assert.equal(summary.days.length, 7);
  assert.equal(summary.days[0].day, '2026-03-04');
  assert.deepEqual(summary.days[6], { day: '2026-03-10', input: 80, cached: 120, output: 20, calls: 2, unreported: 0 });
  assert.equal(summary.days[5].unreported, 1);
  assert.deepEqual(
    summary.models.map((model) => [model.model, model.calls]),
    [
      ['m', 2],
      ['other', 1]
    ]
  );
});

test("days are those of the caller's time zone, whatever the zone of the side that has the data", async () => {
  const usage = store();
  const now = Date.UTC(2026, 2, 10, 12);
  await usage.record(call, Date.UTC(2026, 2, 9, 23, 30));
  const dayOfCall = async (zone: string) => {
    const { days } = await usage.daily(3, { timeZone: zone, now });

    return days.find((day) => day.calls)?.day;
  };

  assert.equal(await dayOfCall('UTC'), '2026-03-09');
  assert.equal(await dayOfCall('Asia/Tokyo'), '2026-03-10');
  assert.equal(await dayOfCall('America/New_York'), '2026-03-09');
});

test('a budget counts a cached token at a tenth of an uncached one', async () => {
  const usage = store();
  await usage.record({ ...call, input: 100_000, cacheRead: 90_000, output: 1000 });
  await usage.record({ ...call, input: 500, cacheRead: 0, output: 0 });
  await usage.record({ ...call, threadId: 'other' });
  assert.equal(await usage.spentBy(['t1'], 0), 10_000 + 9000 + 1000 + 500);
});

test('calls older than a year are deleted, and newer ones kept', async () => {
  const db = createTestDb();
  migrateDatabase(db);
  const usageStore = new DatabaseUsage(wrapTestDb(db));
  const now = new Date(2026, 2, 10, 12);
  await usageStore.record(call, new Date(2025, 2, 8, 23, 59).getTime());
  await usageStore.record(call, new Date(2025, 2, 9, 0, 1).getTime());
  await usageStore.prune(now);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM token_usage').get() as { n: number }).n, 1);
});

const cipher: Cipher = {
  available: () => true,
  encrypt: (secret) => Buffer.from(secret).toString('base64'),
  decrypt: (encrypted) => Buffer.from(encrypted, 'base64').toString()
};

/** An OpenAI-compatible endpoint that answers every request with one short reply. */
const endpoint = (usage: object | undefined) =>
  (async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body));
    const base = { id: 'x', object: 'chat.completion', created: 0, model: 'm' };
    if (!body.stream) {
      return new Response(JSON.stringify({ ...base, choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }], usage }), {
        headers: { 'content-type': 'application/json' }
      });
    }

    const chunks = [
      { ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }] },
      ...(usage ? [{ ...base, object: 'chat.completion.chunk', choices: [], usage }] : [])
    ];

    return new Response(`${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('')}data: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' }
    });
  }) as typeof fetch;

async function modelFor(usage: object | undefined) {
  const usageStore = store();
  const settings = new Settings(mkdtempSync(join(tmpdir(), 'usage-')), cipher);
  settings.setKey('openrouter', 'test-key');
  const providers = new ProviderRegistry(settings, {
    providers: createBuiltinProviders(),
    fetch: endpoint(usage),
    callbacksFor: (providerId, model) => [createUsageRecorder(usageStore, providerId, model)]
  });

  return {
    s: usageStore,
    model: (await providers.resolveModel('openrouter:vendor/m', '')) as unknown as BaseChatModel & Required<Pick<BaseChatModel, 'bindTools'>>
  };
}

const counts = { prompt_tokens: 100, completion_tokens: 7, total_tokens: 107, prompt_tokens_details: { cached_tokens: 40 } };

test('a model is recorded when invoked, streamed, or rebuilt with tools', async () => {
  const { s, model } = await modelFor(counts);
  await model.invoke([new HumanMessage('hi')], { configurable: { thread_id: 't9' } });
  for await (const _ of await model.stream([new HumanMessage('hi')])) {
    void _;
  }

  await model
    .bindTools([{ type: 'function', function: { name: 'f', description: 'f', parameters: { type: 'object', properties: {} } } }])
    .invoke([new HumanMessage('hi')]);
  const [day] = (await s.daily(1, { timeZone })).days;
  assert.deepEqual([day.calls, day.input, day.cached, day.output, day.unreported], [3, 180, 120, 21, 0]);
  assert.deepEqual(
    (await s.daily(1, { timeZone })).models.map((entry) => [entry.provider, entry.model, entry.calls]),
    [['openrouter', 'vendor/m', 3]]
  );
});

test('a reply with no counts is still counted as a call, and marked unreported', async () => {
  const { s, model } = await modelFor(undefined);
  await model.invoke([new HumanMessage('hi')]);
  const [day] = (await s.daily(1, { timeZone })).days;
  assert.deepEqual([day.calls, day.input, day.output, day.unreported], [1, 0, 0, 1]);
});
