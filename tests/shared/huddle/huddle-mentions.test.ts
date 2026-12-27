import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyMention, mentionItems, mentionQuery, mentionedHats, mentionedMembers } from '@mempengy/shared/features/huddle/common/mentions';
import { PRESET_HATS } from '@mempengy/shared/features/huddle/common/hats';

test('the @ word at the end of the draft is the query, and only there', () => {
  assert.equal(mentionQuery('hello @Cr'), 'Cr');
  assert.equal(mentionQuery('@'), '');
  assert.equal(mentionQuery('mail a@b'), null);
  assert.equal(mentionQuery('hello @Cr '), null);
});

test('the menu groups members first, then past members, then experts, filtered by the start of the name', () => {
  const critic = PRESET_HATS.find((hat) => hat.id === 'critic')!;
  const legal = PRESET_HATS.find((hat) => hat.id === 'legal')!;
  const finance = PRESET_HATS.find((hat) => hat.id === 'finance')!;
  const items = mentionItems('', {
    members: [{ name: critic.name, hatId: critic.id, doing: 'editing "Pricing"', status: 'running' }],
    past: [{ name: legal.name, hatId: legal.id }],
    hats: PRESET_HATS
  });
  assert.deepEqual(
    items.map((i) => [i.group, i.name]),
    [
      ['In this Huddle', critic.name],
      ['In this chat before', legal.name],
      ...PRESET_HATS.filter((hat) => hat.id !== critic.id && hat.id !== legal.id).map((hat) => ['Bring in an expert', hat.name])
    ]
  );
  assert.deepEqual(
    mentionItems('cf', { members: [], past: [], hats: PRESET_HATS }).map((i) => i.name),
    [finance.name]
  );
  assert.equal(items[0].hint, 'Editing "Pricing"');
});

test('choosing an item replaces the typed word, and a message names the experts it mentions', () => {
  assert.equal(applyMention('ask @cr', 'Critic'), 'ask @Critic ');
  const critic = PRESET_HATS.find((hat) => hat.id === 'critic')!;
  assert.deepEqual(mentionedHats('@Critic and @nobody and @critic again', PRESET_HATS), [critic]);
});

test('a saved team is one menu item, and choosing it writes each expert name', async () => {
  const { mentionItems, applyItem } = await import('@mempengy/shared/features/huddle/common/mentions');
  const hats = [
    { id: 'critic', name: 'Critic', initials: 'Cr', color: 2, short: 'Finds holes', prompt: '' },
    { id: 'legal', name: 'Legal', initials: 'L', color: 4, short: 'Reads terms', prompt: '' }
  ] as never[];
  const items = mentionItems('la', { members: [], past: [], hats, teams: [{ name: 'Launch', hatIds: ['critic', 'legal'] }] });
  const team = items.find((i) => i.group === 'Teams')!;
  assert.equal(team.name, 'Launch');
  assert.equal(applyItem('Review this @la', team), 'Review this @Critic @Legal ');
});

test('an expert whose name has spaces is found in full, and a prefix of a name is not', async () => {
  const { mentionedHats } = await import('@mempengy/shared/features/huddle/common/mentions');
  const hats = [
    { id: 'custom-1', name: 'Brand Voice', initials: 'BV', color: 4, short: '', prompt: '' },
    { id: 'legal', name: 'Legal', initials: 'L', color: 4, short: '', prompt: '' }
  ] as never[];
  assert.deepEqual(
    mentionedHats('Check it @Brand Voice please', hats).map((hat) => hat.id),
    ['custom-1']
  );
  assert.deepEqual(mentionedHats('@Brand please', hats), [], 'a partial name is not a mention');
  assert.deepEqual(
    mentionedHats('ask @legal and @Brand Voice', hats)
      .map((hat) => hat.id)
      .sort(),
    ['custom-1', 'legal']
  );
});

test('mentionedMembers finds the members a message names with @, in any case, and not a name inside a longer word', () => {
  const members = [{ name: 'Critic' }, { name: 'Legal' }, { name: 'Pen Tester' }];
  assert.deepEqual(
    mentionedMembers('@critic is the price fair? and @Pen Tester too', members).map((member) => member.name),
    ['Critic', 'Pen Tester']
  );
  assert.deepEqual(mentionedMembers('ask@Legal or @Legalese', members), []);
  assert.deepEqual(mentionedMembers('no mention', members), []);
});

test('a name inside a longer name that was written is not mentioned', () => {
  const members = [{ name: 'Legal' }, { name: 'Legal Counsel' }];
  assert.deepEqual(mentionedMembers('Ask @Legal Counsel.', members), [{ name: 'Legal Counsel' }]);
  assert.deepEqual(mentionedMembers('@Legal and @Legal Counsel', members), members);
});
