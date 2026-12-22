import assert from 'node:assert/strict';
import { ThreadStore } from '../src/main/db';
import { ArtifactStore } from '../src/main/artifacts';
import { artifactTools } from '../src/main/agent/tools/artifact-tools';
import { CommentStore } from '../src/main/comments';
import { buildOutline, fillSection, marker, pendingCount, PENDING } from '../src/shared/outline';

const md = buildOutline('Q4 brief', [{ heading: 'Summary', intent: 'one paragraph' }, { heading: 'Pricing', intent: 'tiers' }, { heading: 'Risks' }]);
assert.match(md, /^# Q4 brief/);
assert.equal(pendingCount(md), 3);
assert.ok(md.includes('[[pending: one paragraph]]') && md.includes('[[pending: to be written]]'));

// fill one section, leave the others
let a = fillSection(md, 'Pricing', 'Three tiers.\n\n- Free\n- Pro');
assert.equal(pendingCount(a), 2);
assert.ok(a.includes('## Pricing\n\nThree tiers.') && a.includes('## Risks\n\n[[pending'));
assert.ok(a.indexOf('## Summary') < a.indexOf('## Pricing') && a.indexOf('## Pricing') < a.indexOf('## Risks'));

// a repeated heading in the body is dropped; case and markup in the heading match
a = fillSection(a, '**summary**', '## Summary\n\nShort.');
assert.ok(a.includes('## Summary\n\nShort.') && !a.includes('## Summary\n\n## Summary'));

// written text is protected, unknown heading lists the headings
assert.throws(() => fillSection(a, 'Pricing', 'again'), /already has content/);
assert.throws(() => fillSection(a, 'Nope', 'x'), /There is no heading "Nope".*"Summary"/);

// markers that came back from the editor with escaped brackets still count and still fill
const esc = md.replace(/\[\[pending: tiers\]\]/, '\\[\\[pending: tiers\\]\\]');
assert.equal(pendingCount(esc), 3);
assert.ok(!PENDING.test(fillSection(esc, 'Pricing', 'ok').split('## Risks')[0].split('## Pricing')[1]));

// a section ends at the next heading of the same or higher level, sub-sections included
const nested = '# T\n\n## A\n\n[[pending: a]]\n\n### A1\n\ntext\n\n## B\n\n[[pending: b]]\n';
assert.throws(() => fillSection(nested, 'A', 'x'), /already has content/, 'A holds a sub-section, so it is not pending');
assert.ok(fillSection(nested, 'B', 'done').includes('## B\n\ndone'));

// fenced code with # lines is not a heading
const code = '# T\n\n## Notes\n\n```sh\n# comment\n```\n\n## Setup\n\n[[pending: s]]\n';
assert.ok(fillSection(code, 'Setup', 'hi').includes('## Setup\n\nhi'));
assert.throws(() => fillSection(code, 'comment', 'x'), /There is no heading/);

// through the tools
const threads = new ThreadStore(':memory:');
const T = threads.create('/w', 'm', 'x').id;
const store = new ArtifactStore(threads.db);
const tools: any = Object.fromEntries(artifactTools(store, new CommentStore(threads.db)).map((t: any) => [t.name, t]));
const run = (n: string, args: object) => tools[n].invoke(args, { configurable: { thread_id: T } }) as Promise<string>;
const made = await run('artifact_create', { title: 'Brief', outline: [{ heading: 'One', intent: 'a' }, { heading: 'Two' }] });
assert.match(made, /Created artifact #\d+ "Brief".*2 sections are pending/);
assert.match(await run('artifact_section', { heading: 'One', markdown: 'First.' }), /Wrote "One".*1 sections still pending/);
assert.match(await run('artifact_section', { heading: 'Two', markdown: 'Second.' }), /No sections pending/);
assert.match(await run('artifact_section', { heading: 'Two', markdown: 'again' }), /^Error: Section "Two" already has content/);
assert.match(await run('artifact_create', { title: 'X' }), /^Error: Give either/);
assert.equal(store.get(T)!.markdown.includes('[[pending'), false);
console.log('outline: all checks passed');
