import { test } from 'node:test';
import assert from 'node:assert/strict';
import { meetingMain } from '@mempengy/features/meeting/main';
import { copy } from '@mempengy/shared/features/meeting/copy';
import { meetingTimes } from '@mempengy/features/meeting/times';
import type { FeatureContext } from '@mempengy/core/contrib-host/types';

const at = (zone: string) => ({ name: zone, zone });

test('finds the hours that are working time everywhere, half-hour zones included', () => {
  const times = meetingTimes('2027-01-14', [at('Europe/London'), at('Asia/Kolkata'), at('Asia/Jakarta')]);
  assert.deepEqual(times.shared, [9, 10]);
  assert.deepEqual(
    times.places.map((place) => copy.time(place.times[9])),
    ['09:00', '14:30', '16:00']
  );
  assert.deepEqual(meetingTimes('2027-01-14', [at('Europe/London'), at('Pacific/Auckland')]).shared, []);
});

test('says when a time is on another day', () => {
  const [, tokyo, la] = meetingTimes('2027-01-14', [at('Europe/London'), at('Asia/Tokyo'), at('America/Los_Angeles')]).places;
  assert.equal(copy.time(tokyo.times[20]), '05:00 (next day)');
  assert.equal(copy.time(la.times[3]), '19:00 (day before)');
});

test('follows a clock change in the middle of the day', () => {
  const [london, jakarta] = meetingTimes('2027-03-28', [at('Europe/London'), at('Asia/Jakarta')]).places;
  assert.deepEqual([london.times[0], london.times[1]].map(copy.time), ['00:00', '02:00']);
  assert.deepEqual([jakarta.times[0], jakarta.times[1]].map(copy.time), ['07:00', '08:00']);
});

test('a zone or date that does not exist is an error the agent can act on', async () => {
  const [tool] = (await meetingMain.setup!({} as FeatureContext)).tools!() as unknown as { invoke: (input: object) => Promise<string> }[];
  assert.match(await tool.invoke({ date: '2027-01-14', places: [at('Mars/Base'), at('Asia/Jakarta')] }), /^Error: .*Mars\/Base/);
  assert.match(await tool.invoke({ date: '2027-02-31', places: [at('Asia/Tokyo'), at('Asia/Jakarta')] }), /^Error: 2027-02-31 is not a date/);
  assert.equal(JSON.parse(await tool.invoke({ date: '2027-01-14', places: [at('Asia/Tokyo'), at('Asia/Jakarta')] })).places.length, 2);
});
