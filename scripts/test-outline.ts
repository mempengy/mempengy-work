import type { StructuredToolInterface } from '@langchain/core/tools';
import assert from 'node:assert/strict';
import { openStores } from '../tests/support/stores';
import { wrapSqliteDatabase } from '../src/main/persistence';
import { ArtifactStore } from '../src/main/artifacts';
import { artifactTools } from '../src/main/agent/tools/artifact-tools';
import { CommentStore } from '../src/main/comments';
import { buildOutline, fillSection, pendingCount, PENDING } from '../src/shared/outline';

const md = buildOutline('Q4 brief', [{ heading: 'Summary', intent: 'one paragraph' }, { heading: 'Pricing', intent: 'tiers' }, { heading: 'Risks' }]);
assert.match(md, /^# Q4 brief/);
assert.equal(pendingCount(md), 3);
assert.ok(md.includes('[[pending: one paragraph]]') && md.includes('[[pending: to be written]]'));

// fill one section, leave the others
let filled = fillSection(md, 'Pricing', 'Three tiers.\n\n- Free\n- Pro');
assert.equal(pendingCount(filled), 2);
assert.ok(filled.includes('## Pricing\n\nThree tiers.') && filled.includes('## Risks\n\n[[pending'));
assert.ok(filled.indexOf('## Summary') < filled.indexOf('## Pricing') && filled.indexOf('## Pricing') < filled.indexOf('## Risks'));

// a repeated heading in the body is dropped; case and markup in the heading match
filled = fillSection(filled, '**summary**', '## Summary\n\nShort.');
assert.ok(filled.includes('## Summary\n\nShort.') && !filled.includes('## Summary\n\n## Summary'));

// written text is protected, unknown heading lists the headings
assert.throws(() => fillSection(filled, 'Pricing', 'again'), /already has content/);
assert.throws(() => fillSection(filled, 'Nope', 'x'), /There is no heading "Nope".*"Summary"/);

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
const { db, threads } = openStores();
const appDb = wrapSqliteDatabase(db);
const outlineThreadId = (await threads.create('/w', 'm', { title: 'x' })).id;
const store = new ArtifactStore(appDb);
const tools: Record<string, StructuredToolInterface> = Object.fromEntries(artifactTools(store, new CommentStore(appDb)).map((tool) => [tool.name, tool]));
const run = (toolName: string, args: object) => tools[toolName].invoke(args, { configurable: { thread_id: outlineThreadId } }) as Promise<string>;
const made = await run('artifact_create', { title: 'Brief', outline: [{ heading: 'One', intent: 'a' }, { heading: 'Two' }] });
assert.match(made, /Created artifact #\d+ "Brief".*2 sections are pending/);
assert.match(await run('artifact_section', { heading: 'One', markdown: 'First.' }), /Wrote "One".*1 sections still pending/);
assert.match(await run('artifact_section', { heading: 'Two', markdown: 'Second.' }), /No sections pending/);
assert.match(await run('artifact_section', { heading: 'Two', markdown: 'again' }), /^Error: Section "Two" already has content/);
assert.match(await run('artifact_create', { title: 'X' }), /^Error: Give either/);
assert.equal((await store.get(outlineThreadId))!.markdown.includes('[[pending'), false);
console.log('outline: all checks passed');
