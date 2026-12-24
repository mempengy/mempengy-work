// Files, artifacts and their comments, the browser and background jobs. Part of the stand-in backend, see fakeBackend.
import { followQuotes } from '../../../shared/follow-quote';
import { mergeMarkdown } from '../../../shared/block-merge';
import { retitle } from '../../../shared/doc-title';
import { BLANK_DOC } from '../../../shared/blank-doc';
import { FIXTURE_BLANK_PPTX, FIXTURE_XLSX } from './fixture-xlsx';
import { type Artifact, type ArtifactSummary, type Comment } from '../../../shared/ipc';
import type { Answers } from './fake-answers';

let fakeComments: Comment[] = [];

let fakeCid = 0;

const fakeDocs: Record<string, Artifact[]> = {};

const fakeDoc = (thread: string) =>
  (fakeDocs[thread] ??= [
    {
      id: 1,
      kind: 'doc',
      title: 'Competitor pricing brief',
      markdown: '# Competitor pricing brief\n\nQ4 snapshot of team-plan pricing.\n\n## Key findings\n\n- Acme raised prices 12%\n- Globex added a free tier\n',
      version: 2,
      updatedAt: Date.now() - 5000,
      createdAt: Date.now() - 2 * 86_400_000,
      author: 'persona',
      editor: 'user',
      actor: 'user'
    },
    {
      id: 2,
      kind: 'doc',
      title: 'Launch checklist',
      markdown: '# Launch checklist\n\n- Pricing page\n- Announcement email\n',
      version: 1,
      updatedAt: Date.now() - 9000,
      createdAt: Date.now() - 9000,
      author: 'user',
      editor: 'user',
      actor: 'user'
    },
    {
      id: 3,
      kind: 'office',
      format: 'pptx',
      title: 'Q3 business review',
      markdown: 'Q3 Business Review',
      version: 1,
      updatedAt: Date.now() - 2000,
      createdAt: Date.now() - 86_400_000,
      author: 'member:demo',
      authorName: 'Budget analyst',
      editor: 'persona',
      actor: 'persona'
    },
    {
      id: 5,
      kind: 'office',
      format: 'xlsx',
      title: 'Regional revenue',
      markdown: 'Regional revenue',
      version: 1,
      updatedAt: Date.now() - 4000,
      createdAt: null,
      author: null,
      editor: 'persona',
      actor: 'persona'
    }
  ]);

/** An artifact as the lists show it: everything but its content. */
const summaryOf = ({ markdown: _content, ...rest }: Artifact): ArtifactSummary => ({ ...rest, pending: 0 });

/** Files of the fake office artifacts, as the user last saved them (artifact id -> bytes). */
const fakeOfficeBytes = new Map<number, Uint8Array>();

export const fileAnswers: Answers = {
  'files:tree': async () => [
    { path: 'research', name: 'research', dir: true, depth: 0 },
    { path: 'research/notes.md', name: 'notes.md', dir: false, depth: 1 },
    { path: 'hello.txt', name: 'hello.txt', dir: false, depth: 0 },
    { path: 'q3-review.pptx', name: 'q3-review.pptx', dir: false, depth: 0 },
    { path: 'summary.docx', name: 'summary.docx', dir: false, depth: 0 }
  ],
  'files:read': async (...args) => {
    const path = args[0];
    if (/\.pptx$/.test(path)) {
      const { buildDeck } = await import('../../../main/agent/office/pptx');
      const slides: Parameters<typeof buildDeck>[0]['slides'] = [
        { layout: 'title', title: 'Q3 Business Review', subtitle: 'Growth, risks and the plan for Q4' },
        {
          layout: 'bullets',
          title: 'Revenue grew 18% on strong renewals',
          subtitle: 'Q3 compared with Q2',
          bullets: [
            'Renewals up 22%, led by enterprise accounts',
            '  Three accounts expanded seats by more than 40%',
            'New logo sales were flat against plan',
            'Churn fell to 2.1%, the lowest in two years'
          ]
        },
        {
          layout: 'two_column',
          title: 'What went well and what did not',
          leftTitle: 'Wins',
          left: ['Launched the new tier on time', 'Support response time halved'],
          rightTitle: 'Risks',
          right: ['Hiring is behind plan', 'Pricing pressure in APAC']
        },
        {
          layout: 'table',
          title: 'APAC grew fastest but is the smallest region',
          rows: [
            ['Region', 'Revenue', 'Growth'],
            ['EMEA', '$4.2M', '12%'],
            ['Americas', '$6.8M', '15%'],
            ['APAC', '$3.1M', '24%']
          ]
        },
        {
          layout: 'chart',
          title: 'Revenue rose every month of the quarter',
          chart: { type: 'column', labels: ['Jul', 'Aug', 'Sep'], series: [{ name: 'Revenue ($M)', values: [4.1, 4.6, 5.4] }] }
        },
        {
          layout: 'chart',
          title: 'Enterprise is over half of revenue',
          chart: { type: 'doughnut', labels: ['Enterprise', 'Mid-market', 'SMB'], series: [{ name: 'Share', values: [54, 30, 16] }] }
        },
        { layout: 'quote', quote: 'The new tier paid for itself in the first month.', attribution: 'VP Operations, a customer' },
        { layout: 'closing', title: 'Thank you', subtitle: 'Questions?' }
      ];
      const bytes = new Uint8Array((await buildDeck({ theme: 'clean', slides }, 'arraybuffer')) as unknown as ArrayBuffer);

      return { name: path, size: bytes.length, mtime: 1, bytes };
    }

    const { writeDocx } = await import('../../../main/agent/office/documents');
    const bytes = (await writeDocx(
      '# Quarterly summary\n\nRevenue grew **18%** on strong renewals.\n\n## Highlights\n\n- Renewals up 22%\n- Churn at 2.1%\n\n| Region | Revenue |\n| --- | --- |\n| EMEA | $4.2M |\n| APAC | $3.1M |',
      'uint8array'
    )) as unknown as Uint8Array;

    return { name: path, size: bytes.length, mtime: 1, bytes };
  },
  'files:open': () => undefined,
  'files:reveal': () => undefined,
  'files:delete': () => undefined,
  'workers:list': async () => [
    { threadId: 'w1', name: 'auth-tests', branch: 'pengy/auth-tests-a1b2c3', status: 'running', summary: '', createdAt: Date.now() - 60_000, waiting: true },
    {
      threadId: 'w2',
      name: 'docs',
      branch: 'pengy/docs-d4e5f6',
      status: 'done',
      summary: 'Wrote the API docs.',
      createdAt: Date.now() - 600_000,
      waiting: false
    }
  ],
  'git:state': async () => ({
    worktree: true,
    branch: 'feature/auth',
    detached: false,
    upstream: 'origin/feature/auth',
    ahead: 2,
    behind: 0,
    staged: 1,
    unstaged: 2,
    untracked: 1
  }),
  'git:changes': async () => [
    {
      path: 'src/auth.ts',
      status: 'M',
      before: 'export const a = 1\nexport const b = 2\n',
      after: 'export const a = 1\nexport const b = 3\nexport const c = 4\n'
    },
    { path: 'src/new.ts', status: 'A', before: '', after: 'export {}\n' }
  ],
  'files:changes': async () => [
    { path: 'hello.txt', status: 'A', before: '', after: 'hi from pengy\n' },
    { path: 'research/notes.md', status: 'M', before: 'one\ntwo\nthree\n', after: 'one\n2\nthree\nfour\n' }
  ],
  'artifacts:list': async (...args) => fakeDoc(args[0]).map(summaryOf),
  'artifacts:get': async (...args) => {
    const versions = fakeDoc(args[0]);

    return versions.find((doc) => doc.id === args[1]) ?? versions[versions.length - 1] ?? null;
  },
  'artifacts:holdCursor': async () => undefined,
  'artifacts:save': async (...args) => {
    const doc = fakeDoc(args[0]).find((item) => item.id === args[1]);
    if (doc && doc.kind !== 'doc' && args[3] !== undefined && args[3] !== doc.markdown) {
      return { ...doc };
    }

    if (doc) {
      const before = doc.markdown;
      doc.markdown = args[3] === undefined || doc.kind !== 'doc' ? args[2] : mergeMarkdown(args[3], args[2], doc.markdown);
      const roots = fakeComments.filter((comment) => comment.docId === doc.id && comment.parentId === null);
      followQuotes(before, doc.markdown, roots).forEach((outcome, i) => {
        if (outcome && outcome !== 'lost') {
          Object.assign(roots[i], outcome);
        }
      });
      doc.updatedAt = Date.now();
    }

    return doc ? { ...doc } : null;
  },
  'artifacts:new': async (...args) => {
    const [tid, what] = args;
    const list = fakeDoc(tid);
    const base = { doc: 'Untitled document', xlsx: 'Untitled spreadsheet', pptx: 'Untitled presentation' }[what]!;
    let title = base;
    for (let suffix = 2; list.some((doc) => doc.title === title); suffix++) {
      title = `${base} ${suffix}`;
    }

    const id = Math.max(0, ...list.map((doc) => doc.id)) + 1;
    const row: Artifact = {
      id,
      kind: what === 'doc' ? 'doc' : 'office',
      format: what === 'doc' ? undefined : what,
      title,
      markdown: what === 'doc' ? BLANK_DOC : '',
      version: 1,
      updatedAt: Date.now(),
      createdAt: Date.now(),
      author: 'user',
      editor: 'user',
      actor: 'user'
    };
    list.push(row);
    if (what === 'pptx') {
      fakeOfficeBytes.set(
        id,
        Uint8Array.from(atob(FIXTURE_BLANK_PPTX), (char) => char.charCodeAt(0))
      );
    } else if (what !== 'doc') {
      fakeOfficeBytes.set(id, (await fileAnswers['artifacts:getBytes']!(tid, 5)) as Uint8Array);
    }

    return summaryOf(row);
  },
  'artifacts:rename': async (...args) => {
    const row = fakeDoc(args[0]).find((doc) => doc.id === args[1]);
    if (!row) {
      throw new Error('No such artifact.');
    }

    row.title = String(args[2]).trim();
    if (row.kind === 'doc') {
      row.markdown = retitle(row.markdown, row.title);
    }

    return summaryOf(row);
  },
  'artifacts:delete': async (...args) => {
    const list = fakeDoc(args[0]);
    const at = list.findIndex((doc) => doc.id === args[1]);
    if (at >= 0) {
      list.splice(at, 1);
    }

    return;
  },
  'office:blank': async (...args) => (args[0] === 'pptx' ? Uint8Array.from(atob(FIXTURE_BLANK_PPTX), (char) => char.charCodeAt(0)) : new Uint8Array()),
  'artifacts:getBytes': async (...args) => {
    const saved = fakeOfficeBytes.get(args[1]);
    if (saved) {
      return saved;
    }

    if (args[1] === 3) {
      return ((await fileAnswers['files:read']!('q3-review.pptx')) as { bytes: Uint8Array }).bytes;
    }

    if (args[1] === 5) {
      return Uint8Array.from(atob(FIXTURE_XLSX), (char) => char.charCodeAt(0));
    }

    return null;
  },
  'artifacts:saveBytes': async (...args) => {
    fakeOfficeBytes.set(args[1], args[2]);
    const doc = fakeDoc(args[0]).find((item) => item.id === args[1]);
    if (doc) {
      doc.updatedAt = Date.now();
    }

    return;
  },
  'artifacts:versions': async () => [{ id: 1, version: 1, title: 'Competitor pricing brief', at: Date.now() - 3_600_000, actor: 'persona' }],
  'artifacts:restore': async () => null,
  'comments:list': async (...args) => fakeComments.filter((comment) => !args[1] || comment.docId === args[1]),
  'comments:ask': async () => {},
  'comments:add': async (...args) => {
    const comment = {
      id: ++fakeCid,
      docId: args[1],
      parentId: null,
      quote: args[2].quote,
      anchor: args[2].anchor ?? null,
      body: args[3],
      author: 'user' as const,
      resolved: false,
      createdAt: Date.now()
    };
    fakeComments.push(comment);

    return comment;
  },
  'comments:anchor': async (...args) => {
    const comment = fakeComments.find((candidate) => candidate.id === args[1]);
    if (comment) {
      comment.anchor = args[2];
    }
  },
  'comments:reply': async (...args) => {
    const comment = {
      id: ++fakeCid,
      docId: 1,
      parentId: args[1],
      quote: '',
      anchor: null,
      body: args[2],
      author: 'user' as const,
      resolved: false,
      createdAt: Date.now()
    };
    fakeComments.push(comment);

    return comment;
  },
  'comments:resolve': async (...args) => {
    fakeComments.forEach((comment) => comment.id === args[1] && (comment.resolved = args[2]));
  },
  'comments:delete': async (...args) => {
    fakeComments = fakeComments.filter((comment) => comment.id !== args[1] && comment.parentId !== args[1]);
  },
  'browser:open': async (...args) => ({
    id: args[1],
    threadId: args[0],
    url: args[2] ?? '',
    title: '',
    loading: false,
    canBack: false,
    canForward: false,
    busy: false,
    controlled: false
  }),
  'browser:control': () => undefined,
  'browser:working': () => [],
  'capture:choose': () => undefined,
  'browser:close': () => undefined,
  'browser:bounds': () => undefined,
  'browser:nav': () => undefined,
  'browser:still': async () => '',
  'browser:screenshot': async () => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 1200, height: 900 });
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#222';
    context.font = 'bold 48px sans-serif';
    context.fillText('Simple, transparent pricing', 280, 140);

    return canvas.toDataURL('image/png').split(',')[1];
  },
  'browser:navigate': async (...args) => args[1],
  'jobs:list': async (...args) => [
    {
      id: 'j1',
      threadId: args[0],
      command: 'npm run dev',
      name: 'dev server',
      status: 'running',
      exitCode: null,
      startedAt: Date.now() - 90_000,
      endedAt: null,
      bytes: 120,
      sandboxed: true,
      port: 5173
    }
  ],
  'jobs:output': async () => ({ text: '', next: 0, skipped: 0 }),
  'jobs:kill': () => undefined,
  'jobs:clear': () => undefined,
  'files:turnChange': async (...args) => ({ path: args[3], status: 'M', before: 'one\ntwo\n', after: 'one\n2\n' })
};
