import { cleanTitle, provisionalTitle } from '@mempengy/shared/title';
import { openStores } from '../../tests/support/stores';

let bad = 0;
const ok = (isPassing: boolean, label: string) => (isPassing ? console.log('ok  ', label) : (bad++, console.log('FAIL', label)));
ok(cleanTitle('"Pricing brief for Q4"') === 'Pricing brief for Q4', 'quotes removed');
ok(cleanTitle('Title: **Launch plan**.') === 'Launch plan', 'label, markdown and period removed');
ok(cleanTitle('<think>hmm</think>\nBike history essay') === 'Bike history essay', 'thinking stripped');
ok(cleanTitle('\n\nFirst line\nsecond line') === 'First line', 'first line only');
ok(cleanTitle('   ') === null && cleanTitle('"."') === null, 'nothing usable');
ok((cleanTitle('x'.repeat(100)) ?? '').length <= 60, 'long titles cut');
ok(provisionalTitle('> quoted\n\nwhat is this?') === 'what is this?', 'provisional skips quotes');
ok(provisionalTitle('', 'shot.png') === 'shot.png', 'provisional from attachment name');

const { threads: ts, transcripts } = openStores();
const thread = await ts.create('/tmp', 'm');
await transcripts.appendUser(thread.id, 'help me plan a trip to Lisbon in spring');
ok((await ts.get(thread.id))?.title.startsWith('help me plan') === true && (await ts.canRetitle(thread.id)), 'first message gives a provisional title');
ok(
  (await ts.setGeneratedTitle(thread.id, 'Lisbon spring trip')) === true &&
    (await ts.list()).find((entry) => entry.id === thread.id)?.title === 'Lisbon spring trip',
  'generated title applied'
);
ok(!(await ts.canRetitle(thread.id)) && (await ts.setGeneratedTitle(thread.id, 'Other')) === false, 'not overwritten twice');
const renamed = await ts.create('/tmp', 'm');
await transcripts.appendUser(renamed.id, 'draft the launch email');
await ts.rename(renamed.id, 'My own name');
ok(
  (await ts.setGeneratedTitle(renamed.id, 'Generated')) === false && (await ts.list()).find((entry) => entry.id === renamed.id)?.title === 'My own name',
  'a renamed thread keeps its name'
);
const refactor = await ts.create('/tmp', 'm');
const spaceAt48 = 'Can you help me refactor the authentication flow in our backend';
await transcripts.appendUser(refactor.id, spaceAt48);
ok(!provisionalTitle(spaceAt48).endsWith(' ') && (await ts.canRetitle(refactor.id)), 'a title cut at a space stays provisional');
ok(
  (await ts.setGeneratedTitle(refactor.id, 'Auth flow refactor')) === true &&
    (await ts.list()).find((entry) => entry.id === refactor.id)?.title === 'Auth flow refactor',
  'generated title applied after 48-char boundary space'
);
console.log(bad ? `${bad} failed` : 'title: all checks passed');
process.exit(bad ? 1 : 0);
