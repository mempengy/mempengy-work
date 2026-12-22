import { cleanTitle, provisionalTitle } from '../src/shared/title';
import { ThreadStore } from '../src/main/db';

let bad = 0;
const ok = (c: boolean, m: string) => (c ? console.log('ok  ', m) : (bad++, console.log('FAIL', m)));
ok(cleanTitle('"Pricing brief for Q4"') === 'Pricing brief for Q4', 'quotes removed');
ok(cleanTitle('Title: **Launch plan**.') === 'Launch plan', 'label, markdown and period removed');
ok(cleanTitle('<think>hmm</think>\nBike history essay') === 'Bike history essay', 'thinking stripped');
ok(cleanTitle('\n\nFirst line\nsecond line') === 'First line', 'first line only');
ok(cleanTitle('   ') === null && cleanTitle('"."') === null, 'nothing usable');
ok((cleanTitle('x'.repeat(100)) ?? '').length <= 60, 'long titles cut');
ok(provisionalTitle('> quoted\n\nwhat is this?') === 'what is this?', 'provisional skips quotes');
ok(provisionalTitle('', 'shot.png') === 'shot.png', 'provisional from attachment name');

const ts = new ThreadStore(':memory:');
const t = ts.create('/tmp', 'm', 'New chat');
ok(ts.untitled(t.id) === null, 'no messages: nothing to title');
ts.appendUser(t.id, 'help me plan a trip to Lisbon in spring');
ok(ts.untitled(t.id)?.text.startsWith('help me plan') === true, 'first message gives a provisional title');
ok(
  ts.setGeneratedTitle(t.id, 'Lisbon spring trip') === true && ts.list().find((x) => x.id === t.id)?.title === 'Lisbon spring trip',
  'generated title applied'
);
ok(ts.untitled(t.id) === null && ts.setGeneratedTitle(t.id, 'Other') === false, 'not overwritten twice');
const u = ts.create('/tmp', 'm', 'New chat');
ts.appendUser(u.id, 'draft the launch email');
ts.rename(u.id, 'My own name');
ok(ts.setGeneratedTitle(u.id, 'Generated') === false && ts.list().find((x) => x.id === u.id)?.title === 'My own name', 'a renamed thread keeps its name');
const v = ts.create('/tmp', 'm', 'New chat');
const spaceAt48 = 'Can you help me refactor the authentication flow in our backend';
ts.appendUser(v.id, spaceAt48);
ok(!provisionalTitle(spaceAt48).endsWith(' ') && ts.untitled(v.id) !== null, 'space at character 48 still matches provisional title');
ok(
  ts.setGeneratedTitle(v.id, 'Auth flow refactor') === true && ts.list().find((x) => x.id === v.id)?.title === 'Auth flow refactor',
  'generated title applied after 48-char boundary space'
);
console.log(bad ? `${bad} failed` : 'title: all checks passed');
process.exit(bad ? 1 : 0);
