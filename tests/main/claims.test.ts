import { test } from 'node:test';
import { wrapSqliteDatabase } from '../../src/main/persistence/sqlite-dialect';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../../src/main/migrations';
import { ArtifactStore } from '../../src/main/artifacts';
import { ClaimStore } from '../../src/main/claims';
import type { Actor } from '../../src/shared/actor';

const TTL = 600_000;

async function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 'T', 'm', 1, 1)").run();
  const artifacts = new ArtifactStore(wrapSqliteDatabase(db));
  const doc = (await artifacts.create('t1', 'Brief', '# Pricing\n\nText.\n'));
  const clock = { now: Date.parse('2026-12-21T14:00:00') };
  const names: Record<string, string> = { 'agent:m1': 'Critic', 'agent:m2': 'Legal' };
  const claims = new ClaimStore(
    wrapSqliteDatabase(db),
    (actorId: Actor) => names[actorId] ?? 'Member',
    () => clock.now
  );

  return { doc, claims, clock };
}

const critic = 'agent:m1' as Actor;
const legal = 'agent:m2' as Actor;

test('a member takes a part; a second member is refused with who holds it and until when', async () => {
  const { doc, claims } = await setup();
  (await claims.claim(doc.id, 'heading:Pricing', critic, TTL));
  assert.deepEqual(
    (await claims.list(doc.id)).map((claim) => [claim.part, claim.actor]),
    [['heading:Pricing', critic]]
  );
  await assert.rejects(
    async () => (await claims.claim(doc.id, 'heading:Pricing', legal, TTL)),
    (e: Error) => {
      assert.match(e.message, new RegExp(`^heading:Pricing of #${doc.id} is being edited by Critic until \\d\\d:\\d\\d\\. `));

      return true;
    }
  );
});

test('claiming a part you hold renews it, and other parts stay free', async () => {
  const { doc, claims, clock } = await setup();
  (await claims.claim(doc.id, 'heading:Pricing', critic, TTL));
  clock.now += 300_000;
  const renewed = (await claims.claim(doc.id, 'heading:Pricing', critic, TTL));
  assert.equal(renewed.expiresAt, clock.now + TTL);
  (await claims.claim(doc.id, 'heading:Scope', legal, TTL));
  assert.equal((await claims.list(doc.id)).length, 2);
});

test('a claim expires unless renewed, and expired ones are dropped when the part is claimed again', async () => {
  const { doc, claims, clock } = await setup();
  (await claims.claim(doc.id, 'heading:Pricing', critic, TTL));
  clock.now += TTL + 1;
  assert.equal((await claims.list(doc.id)).length, 0);
  (await claims.claim(doc.id, 'heading:Pricing', legal, TTL)); // no refusal: the old claim expired
  assert.deepEqual(
    (await claims.list(doc.id)).map((claim) => claim.actor),
    [legal]
  );
});

test('release frees a part for others, and releaseAll drops every claim of a member', async () => {
  const { doc, claims } = await setup();
  (await claims.claim(doc.id, 'heading:Pricing', critic, TTL));
  (await claims.claim(doc.id, 'heading:Scope', critic, TTL));
  (await claims.claim(doc.id, 'page', legal, TTL));
  (await claims.release(doc.id, 'heading:Pricing', legal)); // not theirs: nothing happens
  assert.equal((await claims.list(doc.id)).length, 3);
  (await claims.release(doc.id, 'heading:Pricing', critic));
  assert.deepEqual(
    (await claims.list(doc.id))
      .map((claim) => claim.part)
      .sort(),
    ['heading:Scope', 'page']
  );
  (await claims.releaseAll(critic));
  assert.deepEqual(
    (await claims.list(doc.id)).map((claim) => claim.part),
    ['page']
  );
  assert.equal((await claims.holds(doc.id, 'page', legal)), true);
});
