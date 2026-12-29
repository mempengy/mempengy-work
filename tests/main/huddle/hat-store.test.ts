import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '../../support/db-fixture';
import { migrateDatabase } from '../../support/db-fixture';
import { HatStore, TeamStore, hatLookup } from '@mempengy/features/huddle/server/hat-store';
import { PRESET_HATS } from '@mempengy/shared/features/huddle/common/hats';
import { huddleDatabaseOf, huddleDbOf } from '../../support/huddle-db';

function setup() {
  const db = createTestDb();
  migrateDatabase(db);

  return { hats: new HatStore(huddleDbOf(db)), teams: new TeamStore(huddleDbOf(db)) };
}

const input = { name: 'Brand Voice', color: 4, short: 'Keeps the wording plain', prompt: 'Check that each sentence sounds like the company.' };

test('a custom expert is saved with its own id, initials and avatar, and found by id beside the presets', () => {
  const { hats } = setup();
  const hat = hats.save({ ...input, avatar: { headwear: 'headset', outfit: 'hi-vis' }, model: 'provider:fast' });
  assert.match(hat.id, /^custom-/);
  assert.equal(hat.initials, 'BV');
  assert.deepEqual(hat.avatar, { headwear: 'headset', outfit: 'hi-vis' });
  assert.equal(hat.model, 'provider:fast');
  const find = hatLookup(hats);
  assert.equal(find(hat.id)?.name, 'Brand Voice');
  assert.equal(find(PRESET_HATS[0].id)?.id, PRESET_HATS[0].id);
  assert.equal(hats.list().length, 1);
});

test('an edit keeps the id; presets cannot be changed or removed; bad input is refused in plain words', () => {
  const { hats } = setup();
  const hat = hats.save(input);
  const edited = hats.save({ ...input, id: hat.id, name: 'Voice' });
  assert.equal(edited.id, hat.id);
  assert.equal(edited.name, 'Voice');
  assert.throws(() => hats.save({ ...input, id: PRESET_HATS[0].id }), /A preset expert cannot be changed/);
  assert.throws(() => hats.remove(PRESET_HATS[0].id), /cannot be removed/);
  assert.throws(() => hats.save({ ...input, name: '  ' }), /needs a name/);
  assert.throws(() => hats.save({ ...input, color: 9 }), /one of the eight colours/);
  hats.remove(hat.id);
  assert.equal(hats.list().length, 0);
});

test('a saved team keeps its experts in order, and an edit keeps its id', () => {
  const { teams } = setup();
  const team = teams.save({ name: 'Launch', hatIds: ['critic', 'legal', 'critic'] });
  assert.deepEqual(team.hatIds, ['critic', 'legal']);
  const e = teams.save({ id: team.id, name: 'Launch review', hatIds: ['legal'] });
  assert.equal(e.id, team.id);
  assert.deepEqual(
    teams.list().map((team) => [team.name, team.hatIds]),
    [['Launch review', ['legal']]]
  );
  assert.throws(() => teams.save({ name: 'Empty', hatIds: [] }), /at least one expert/);
  teams.remove(team.id);
  assert.equal(teams.list().length, 0);
});

test('a description over the limit is refused, and one cut mid-word by the old limit is tidied on read', async () => {
  const db = createTestDb();
  migrateDatabase(db);
  const hats = new HatStore(huddleDbOf(db));
  const hat = hats.save({ ...input, short: 'a'.repeat(160) });
  assert.equal(hat.short.length, 160);
  assert.throws(() => hats.save({ ...input, short: 'a'.repeat(161) }), /at most 160 characters/);

  const cutOff = 'Stress-tests access, identity, blast radius and auditability of an agentic emplo';
  const records = huddleDbOf(db);
  const featureDb = huddleDatabaseOf(db);
  await records.flush();
  await featureDb.run(featureDb.kysely.updateTable('hats').set({ short: cutOff }).where('id', '=', hat.id));
  await records.reload();
  assert.equal(hats.get(hat.id)?.short, 'Stress-tests access, identity, blast radius and auditability of an agentic…');
});

test('an expert cannot take the name of the agent', () => {
  const db = createTestDb();
  migrateDatabase(db);
  const hats = new HatStore(huddleDbOf(db), () => 'Pengy');
  assert.throws(() => hats.save({ ...input, name: 'pengy' }), /main chat/);
  assert.equal(hats.list().length, 0);
});
