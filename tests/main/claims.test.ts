import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../../src/main/migrations';
import { ArtifactStore } from '../../src/main/artifacts';
import { ClaimStore } from '../../src/main/claims';
import type { Actor } from '../../src/shared/actor';

const TTL = 600_000;

function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 'T', 'm', 1, 1)").run();
  const artifacts = new ArtifactStore(db);
  const doc = artifacts.create('t1', 'Brief', '# Pricing\n\nText.\n');
  const clock = { now: Date.parse('2026-12-21T14:00:00') };
  const names: Record<string, string> = { 'member:m1': 'Critic', 'member:m2': 'Legal' };
  const claims = new ClaimStore(
    db,
    (actorId: Actor) => names[actorId] ?? 'Member',
    () => clock.now
  );

  return { doc, claims, clock };
}

const critic = 'member:m1' as Actor;
const legal = 'member:m2' as Actor;

test('a member takes a part; a second member is refused with who holds it and until when', () => {
  const { doc, claims } = setup();
  claims.claim(doc.id, 'heading:Pricing', critic, TTL);
  assert.deepEqual(
    claims.list(doc.id).map((claim) => [claim.part, claim.actor]),
    [['heading:Pricing', critic]]
  );
  assert.throws(
    () => claims.claim(doc.id, 'heading:Pricing', legal, TTL),
    (e: Error) => {
      assert.match(e.message, new RegExp(`^heading:Pricing of #${doc.id} is being edited by Critic until \\d\\d:\\d\\d\\. `));

      return true;
    }
  );
});

test('claiming a part you hold renews it, and other parts stay free', () => {
  const { doc, claims, clock } = setup();
  claims.claim(doc.id, 'heading:Pricing', critic, TTL);
  clock.now += 300_000;
  const renewed = claims.claim(doc.id, 'heading:Pricing', critic, TTL);
  assert.equal(renewed.expiresAt, clock.now + TTL);
  claims.claim(doc.id, 'heading:Scope', legal, TTL);
  assert.equal(claims.list(doc.id).length, 2);
});

test('a claim expires unless renewed, and expired ones are dropped when the part is claimed again', () => {
  const { doc, claims, clock } = setup();
  claims.claim(doc.id, 'heading:Pricing', critic, TTL);
  clock.now += TTL + 1;
  assert.equal(claims.list(doc.id).length, 0);
  claims.claim(doc.id, 'heading:Pricing', legal, TTL); // no refusal: the old claim expired
  assert.deepEqual(
    claims.list(doc.id).map((claim) => claim.actor),
    [legal]
  );
});

test('release frees a part for others, and releaseAll drops every claim of a member', () => {
  const { doc, claims } = setup();
  claims.claim(doc.id, 'heading:Pricing', critic, TTL);
  claims.claim(doc.id, 'heading:Scope', critic, TTL);
  claims.claim(doc.id, 'page', legal, TTL);
  claims.release(doc.id, 'heading:Pricing', legal); // not theirs: nothing happens
  assert.equal(claims.list(doc.id).length, 3);
  claims.release(doc.id, 'heading:Pricing', critic);
  assert.deepEqual(
    claims
      .list(doc.id)
      .map((claim) => claim.part)
      .sort(),
    ['heading:Scope', 'page']
  );
  claims.releaseAll(critic);
  assert.deepEqual(
    claims.list(doc.id).map((claim) => claim.part),
    ['page']
  );
  assert.equal(claims.holds(doc.id, 'page', legal), true);
});
