import { test } from 'node:test';
import { wrapSqliteDatabase } from '../../src/main/persistence/sqlite-dialect';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../../src/main/migrations';
import { ArtifactStore } from '../../src/main/artifacts';
import { CommentStore } from '../../src/main/comments';
import { artifactTools } from '../../src/main/agent/tools/artifact-tools';
import { lintDoc, type LinkTarget } from '../../src/main/agent/documents/doc-lint';

type Invokable = { invoke: (input: object, config: object) => Promise<unknown> };

const artifacts: LinkTarget[] = [
  { id: 1, kind: 'doc' },
  { id: 2, kind: 'flow' }
];
const fence = (lang: string, code: string) => `\`\`\`${lang}\n${code}\n\`\`\``;
const lint = async (md: string) => {
  const findings = await lintDoc(md, artifacts);

  return findings.map((finding) => `${finding.level}:${finding.line}`);
};

test('a tidy document has no findings', async () => {
  const md = [
    '# Title',
    fence('mermaid', 'flowchart LR\n  A["one<br/>two"] --> B'),
    '[[flow:2|Map]]',
    '\\[\\[flow:2|Map]]',
    'Write `[[flow:99]]` to link.',
    '| a | b |\n|---|---|\n| 1 \\| 2 | 3 |\n| 4 |',
    fence('js', 'const x = 1'),
    '````md\n```mermaid\nnot a diagram\n````',
    '> ```js\n> quoted\n> ```',
    '    indented code'
  ].join('\n\n');
  assert.deepEqual(await lintDoc(md, artifacts), []);
});

test('common diagram types parse without a browser', async () => {
  const codes = [
    'sequenceDiagram\n  A->>B: hi',
    'classDiagram\n  class A { +int x }',
    'stateDiagram-v2\n  [*] --> A',
    'erDiagram\n  A ||--o{ B : has',
    'gantt\n  title x\n  section s\n  t :a, 2026-01-01, 3d',
    'mindmap\n  root\n    a',
    'pie\n  "a" : 1',
    'timeline\n  2020 : a',
    'gitGraph\n  commit',
    'flowchart TD\n  A --> B\n  click A "https://example.com" "tip"',
    '---\ntitle: T\n---\nflowchart LR\n  A-->B'
  ];
  assert.deepEqual(await lintDoc(codes.map((code) => fence('mermaid', code)).join('\n\n')), []);
});

test('broken diagrams are reported with their section and line', async () => {
  const md = [
    '## Flow',
    fence('mermaid', 'flowchart LR\n  A[Start --> B'),
    '## Other',
    fence('Mermaid', 'flowchat LR\n  A-->B'),
    `- item\n\n  ${fence('mermaid', 'pie\n a : x').replace(/\n/g, '\n  ')}`
  ].join('\n\n');
  const found = await lintDoc(md);
  assert.deepEqual(
    found.map((finding) => [finding.level, finding.line, finding.section]),
    [
      ['error', 3, 'Flow'],
      ['error', 10, 'Other'],
      ['error', 17, 'Other']
    ]
  );
  assert.match(found[0].message, /Unclosed node label/);
  assert.match(found[1].message, /No diagram type detected/);
});

test('unclosed fences', async () => {
  assert.deepEqual(await lint('text\n\n```js\nconst x = 1\n\n## Lost'), ['error:3']);
  assert.deepEqual(await lint('```'), ['error:1']);
  assert.deepEqual(await lint('````\ncode\n```'), ['error:1']);
});

test('links to artifacts', async () => {
  assert.deepEqual(await lint('[[flow:9|Gone]]'), ['error:1']);
  assert.deepEqual(await lint('[[html:2]]'), ['error:1']);
  // Inside a sentence or a table a marker shows as an inline link, so it is not a fault.
  assert.deepEqual(await lint('See [[flow:2|Map]] here.'), []);
  assert.deepEqual(await lint('Intro\n[[flow:2]]'), []);
  assert.deepEqual(await lint('| a |\n|---|\n| [[flow:2]] |'), []);
});

test('unsupported blocks, wide table rows and pending sections', async () => {
  assert.deepEqual(await lint(fence('mmd', 'flowchart LR')), ['warning:1']);
  assert.deepEqual(await lint(fence('a2ui', '{}')), ['warning:1']);
  assert.deepEqual(await lint(fence('mermaid', '')), ['warning:1']);
  assert.deepEqual(await lint('| a | b |\n|---|---|\n| 1 | 2 | 3 |'), ['warning:3']);
  assert.deepEqual(await lint('## Later\n\n[[pending: costs]]'), ['note:3']);
});

test('writes report broken syntax, and artifact_lint checks what is there', async () => {
  const db = new DatabaseSync(':memory:');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 'T', 'm', 1, 1)").run();
  const tools = artifactTools(new ArtifactStore(wrapSqliteDatabase(db)), new CommentStore(wrapSqliteDatabase(db)));
  const call = async (name: string, args: object) =>
    String(await (tools.find((tool) => tool.name === name) as unknown as Invokable).invoke(args, { configurable: { thread_id: 't1' } }));
  const broken = fence('mermaid', 'flowchart LR\n  A[Start --> B');
  assert.match(await call('artifact_create', { title: 'D', markdown: `# D\n\n${broken}` }), /Problems found[\s\S]*line 3 \(under "D"\)/);
  assert.match(await call('artifact_lint', {}), /does not parse/);
  const fenceId = (await call('artifact_read', {})).match(/\[([^\]]+)\] ```mermaid/)![1];
  assert.doesNotMatch(
    await call('artifact_block', { base_revision: 1, operations: [{ op: 'replace', block_id: fenceId, old_text: 'A[Start', new_text: 'A[Start]' }] }),
    /Problems found/
  );
  assert.match(await call('artifact_lint', {}), /^No problems found/);
  assert.doesNotMatch(await call('artifact_create', { title: 'Outline', outline: [{ heading: 'One' }] }), /Problems found/);
});

test('doc and office links are checked, and a link inside a sentence is fine', async () => {
  const targets: LinkTarget[] = [
    { id: 1, kind: 'doc' },
    { id: 3, kind: 'file' }
  ];
  assert.deepEqual(await lintDoc('See [[doc:1|A]] and [[file:3|B]] for more.\n\n## About [[doc:1]]', targets), []);
  const found = await lintDoc('Gone: [[doc:9]].\n\nWrong: [[file:1]].', targets);
  assert.deepEqual(
    found.map((finding) => [finding.level, finding.line]),
    [
      ['error', 1],
      ['error', 3]
    ]
  );
});
