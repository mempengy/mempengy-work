import { cleanTitle, provisionalTitle } from '../src/shared/title';
import { ThreadStore } from '../src/main/db';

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

const ts = new ThreadStore(':memory:');
const thread = ts.create('/tmp', 'm', { title: 'New chat' });
ok(ts.untitled(thread.id) === null, 'no messages: nothing to title');
ts.appendUser(thread.id, 'help me plan a trip to Lisbon in spring');
ok(ts.untitled(thread.id)?.text.startsWith('help me plan') === true, 'first message gives a provisional title');
ok(
  ts.setGeneratedTitle(thread.id, 'Lisbon spring trip') === true && ts.list().find((entry) => entry.id === thread.id)?.title === 'Lisbon spring trip',
  'generated title applied'
);
ok(ts.untitled(thread.id) === null && ts.setGeneratedTitle(thread.id, 'Other') === false, 'not overwritten twice');
const renamed = ts.create('/tmp', 'm', { title: 'New chat' });
ts.appendUser(renamed.id, 'draft the launch email');
ts.rename(renamed.id, 'My own name');
ok(
  ts.setGeneratedTitle(renamed.id, 'Generated') === false && ts.list().find((entry) => entry.id === renamed.id)?.title === 'My own name',
  'a renamed thread keeps its name'
);
const refactor = ts.create('/tmp', 'm', { title: 'New chat' });
const spaceAt48 = 'Can you help me refactor the authentication flow in our backend';
ts.appendUser(refactor.id, spaceAt48);
ok(!provisionalTitle(spaceAt48).endsWith(' ') && ts.untitled(refactor.id) !== null, 'space at character 48 still matches provisional title');
ok(
  ts.setGeneratedTitle(refactor.id, 'Auth flow refactor') === true && ts.list().find((entry) => entry.id === refactor.id)?.title === 'Auth flow refactor',
  'generated title applied after 48-char boundary space'
);
console.log(bad ? `${bad} failed` : 'title: all checks passed');
process.exit(bad ? 1 : 0);
