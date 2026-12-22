import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Settings } from '../../src/main/settings';

const cipher = { available: () => false, encrypt: (value: string) => value, decrypt: (value: string) => value };
const folder = (stored?: object) => {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-onboarding-'));
  if (stored) {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify(stored));
  }

  return dir;
};

test('a fresh install is onboarded once, as Pengy', () => {
  const dir = folder();
  const first = new Settings(dir, cipher);
  assert.equal(first.public().onboarded, false);
  assert.equal(first.profile.personaName, 'Pengy');
  // Quitting halfway, after the name was saved, shows the dialog again.
  first.setProfile({ userName: 'Sam' });
  assert.equal(new Settings(dir, cipher).public().onboarded, false);
  first.finishOnboarding();
  assert.equal(new Settings(dir, cipher).public().onboarded, true);
});

test('an existing install skips it and moves off the old default name', () => {
  const settings = new Settings(folder({ profile: { personaName: 'Mempengy', tone: '', userName: '' } }), cipher);
  assert.equal(settings.public().onboarded, true);
  assert.equal(settings.profile.personaName, 'Pengy');
});

test('a chosen persona name is kept', () => {
  const settings = new Settings(folder({ profile: { personaName: 'Skipper', tone: '', userName: '' } }), cipher);
  assert.equal(settings.profile.personaName, 'Skipper');
});

test('the welcome can be shown again without resetting anything', () => {
  const dir = folder({ profile: { personaName: 'Skipper', tone: '', userName: 'Sam' } });
  new Settings(dir, cipher).restartOnboarding();
  const again = new Settings(dir, cipher);
  assert.equal(again.public().onboarded, false);
  assert.deepEqual(again.profile, { personaName: 'Skipper', tone: '', userName: 'Sam' });
});
