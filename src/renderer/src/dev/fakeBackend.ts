// A stand-in for the Electron backend, so the UI runs in a plain browser tab (design work, previews). Never loaded inside Electron.
import { PRESET_HATS } from '../../../shared/huddle/hats';
import { mergeMarkdown } from '../../../shared/block-merge';
import { blankDoc } from '../../../shared/blank-doc';
import { FIXTURE_BLANK_PPTX, FIXTURE_XLSX } from './fixture-xlsx';
import type { PermissionMode, ThreadMode } from '../../../shared/events';
import type {
  Artifact,
  ArtifactSummary,
  Channel,
  Comment,
  IpcInvoke,
  McpServerInfo,
  ModelEntry,
  PluginsState,
  SkillInfo,
  Profile,
  ProjectInfo,
  ProjectPatch,
  ProviderId,
  ProviderMeta,
  ProviderUsage,
  PublicSettings,
  SideChatInfo,
  SideChatSource,
  ThreadRow,
  WorkspaceTree
} from '../../../shared/ipc';
import { threads as mockThreads } from './mock';
import { fakeAnswer, fakeItems, fakeSnapshot, fakeQueue, fakeResume, fakeSend, fakeStop } from './fakeAgent';
import { findModel, formatModelRef } from '../../../shared/model-ref';

const FAKE_PROVIDERS: ProviderMeta[] = [
  { id: 'anthropic', label: 'Anthropic', mark: 'An', auth: [{ kind: 'apiKey', hint: 'sk-ant-…' }], supportsToolResultImages: true, supportsUsageLimits: true },
  { id: 'openai', label: 'OpenAI', mark: 'AI', auth: [{ kind: 'apiKey', hint: 'sk-…' }], supportsToolResultImages: false, supportsUsageLimits: true },
  { id: 'google', label: 'Google Gemini', mark: 'Gm', auth: [{ kind: 'apiKey', hint: 'AIza…' }], supportsToolResultImages: true, supportsUsageLimits: false },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    mark: 'OR',
    auth: [
      { kind: 'pkce', label: 'Sign in with OpenRouter' },
      { kind: 'apiKey', hint: 'sk-or-…' }
    ],
    supportsToolResultImages: false,
    supportsUsageLimits: true
  },
  {
    id: 'opencode-go',
    label: 'OpenCode Go',
    mark: 'Go',
    auth: [
      { kind: 'deviceCode', label: 'Sign in with OpenCode', supportsRefresh: true },
      { kind: 'apiKey', hint: 'OpenCode Go API key' }
    ],
    supportsToolResultImages: false,
    supportsUsageLimits: true
  },
  {
    id: 'opencode',
    label: 'OpenCode Zen',
    mark: 'Zn',
    auth: [
      { kind: 'deviceCode', label: 'Sign in with OpenCode', supportsRefresh: true },
      { kind: 'apiKey', hint: 'OpenCode Zen API key' }
    ],
    supportsToolResultImages: false,
    supportsUsageLimits: false
  },
  {
    id: 'ollama',
    label: 'Ollama (local)',
    mark: 'Ol',
    auth: [{ kind: 'url', defaultUrl: 'http://127.0.0.1:11434', label: 'Ollama address' }],
    supportsToolResultImages: false,
    supportsUsageLimits: false
  }
];

// --- Backend: the Electron bridge, or an in-memory stand-in so the UI is usable in a plain browser tab. ---
const fakeSettings: PublicSettings = {
  providers: FAKE_PROVIDERS,
  keys: Object.fromEntries(FAKE_PROVIDERS.map((p) => [p.id, false])) as Record<string, boolean>,
  authStatus: Object.fromEntries(FAKE_PROVIDERS.map((p) => [p.id, { connected: false }])),
  ollamaUrl: 'http://127.0.0.1:11434',
  customProviders: [],
  models: [],
  activeModel: '',
  helperModels: { explore: '', research: '', quick: '' },
  workspace: '/Users/demo/pengy-harness',
  recents: ['/Users/demo/pengy-harness', '/Users/demo/notes'],
  contextLimits: {},
  activeVariants: {},
  permissionMode: 'ask',
  sandbox: { enabled: true, network: false, registries: true },
  sandboxAvailable: true,
  sandboxLabel: 'macOS Seatbelt',
  computerUse: false,
  huddleBudget: 5_000_000,
  maxParallelAgents: 2,
  huddleHatch: true,
  huddleHatchLimit: 12,
  huddleEnabled: true,
  codegraphEnabled: false,
  search: { provider: 'duckduckgo', searxngUrl: '', keys: { duckduckgo: false, brave: false, tavily: false, exa: false, searxng: false } },
  instructions: '',
  profile: { personaName: 'Pengy', tone: '', userName: '' },
  // Add ?onboarding to the preview URL to see the first-launch dialog.
  onboarded: typeof location === 'undefined' || !location.search.includes('onboarding'),
  encryptionAvailable: true
};
const FAKE_PLUGINS = [
  ['pr-review', 'Review pull requests the way your team does', 'development', 'Acme', '1.2.0'],
  ['postgres', 'Query and explore PostgreSQL databases', 'database', 'Supabase', '0.9.1'],
  ['sentry', 'Look into errors and releases in Sentry', 'monitoring', 'Sentry', '2.0.0'],
  ['notion-notes', 'Search and write pages in Notion', 'productivity', 'Notion', '1.0.3'],
  ['figma-handoff', 'Pull design details from Figma into code', 'design', 'Figma', '1.4.0'],
  ['security-scan', 'Audit dependencies and flag known vulnerabilities', 'security', 'Snyk', '3.1.0'],
  ['deploy-helper', 'Plan and check deployments', 'deployment', 'Acme', '0.5.0'],
  ['agent-sdk-dev', 'Commands and agents for building with the Agent SDK', 'development', 'Anthropic', '1.0.0']
].map(([name, description, category, author, version]) => ({
  key: `${name}@official`,
  name,
  displayName: undefined,
  marketplace: 'official',
  description,
  category,
  author,
  version,
  installed: false,
  updateAvailable: false
}));
let fakePlugins: PluginsState = { marketplaces: [], catalog: [], installed: [] };
const fakeSnap = () => ({
  marketplaces: [...fakePlugins.marketplaces],
  catalog: fakePlugins.catalog.map((c) => ({
    ...c,
    installed: fakePlugins.installed.some((i) => i.key === c.key),
    unsupported: c.name === 'deploy-helper' ? 'Hosted outside GitHub, which Mempengy cannot fetch yet.' : undefined
  })),
  installed: [...fakePlugins.installed]
});
let fakeMemory: { id: number; text: string; at: number }[] = [
  { id: 1, text: 'Prefers short answers, British English', at: Date.now() - 86400000 },
  { id: 2, text: 'Works in the finance team at Acme', at: Date.now() - 3600000 }
];
let fakeMcp: McpServerInfo[] = [];
let fakeSkills: SkillInfo[] = [
  {
    id: 'user:weekly-report',
    dir: 'weekly-report',
    name: 'weekly-report',
    description: 'Use when the user asks for a weekly status report: lead with wins, then risks, then next steps.',
    source: 'user',
    enabled: true
  },
  {
    id: 'user:brand-voice',
    dir: 'brand-voice',
    name: 'brand-voice',
    description: 'Write in our brand voice: plain, warm, no jargon. Use for any customer-facing copy.',
    source: 'user',
    enabled: false
  },
  {
    id: 'project:release-notes',
    dir: 'release-notes',
    name: 'release-notes',
    description: 'Turn merged pull requests into release notes in the format this repository uses.',
    source: 'project',
    enabled: true
  }
];
let fakeProjectMd = { path: '/Users/demo/pengy-harness/AGENTS.md', exists: true, content: 'Use TypeScript strict mode.\nPrefer small, focused commits.\n' };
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
let fakeTree: WorkspaceTree = {
  workspaces: [{ id: 'ws-personal', name: 'Personal', createdAt: Date.now() - 86_400_000 }],
  projects: [
    {
      id: 'proj-demo',
      workspaceId: 'ws-personal',
      name: 'pengy-harness',
      instructions: '',
      folderPath: '/Users/demo/pengy-harness',
      extraFolders: ['/Users/demo/design-system'],
      mode: 'code',
      allowedCommands: ['npm test'],
      createdAt: Date.now() - 86_400_000
    },
    {
      id: 'proj-notes',
      workspaceId: 'ws-personal',
      name: 'Research notes',
      instructions: 'Keep summaries concise.',
      folderPath: null,
      extraFolders: [],
      mode: 'work',
      allowedCommands: [],
      createdAt: Date.now() - 43_200_000
    }
  ]
};
let fakeThreads: ThreadRow[] = mockThreads.map((t, i) => ({
  id: t.id,
  title: t.title,
  workspace: fakeSettings.workspace,
  workspaceId: 'ws-personal',
  projectId: /refactor|fix|test/i.test(t.title) ? 'proj-demo' : i === 0 ? 'proj-notes' : null,
  model: fakeSettings.activeModel,
  mode: (/refactor|fix|test/i.test(t.title) ? 'code' : 'work') as ThreadMode,
  plan: false,
  huddle: false,
  permission: null,
  updatedAt: Date.now() - i * 3_600_000
}));
const fakeSideChats = new Map<string, SideChatInfo[]>();

const FAKE_MODELS: Partial<Record<ProviderId, string[]>> = {
  anthropic: ['claude-opus-5-5', 'claude-sonnet-5-5'],
  'opencode-go': ['glm-5.3', 'deepseek-v4-pro'],
  opencode: ['big-pickle']
};
const FAKE_VARIANTS: Record<string, string[]> = { 'glm-5.3': ['low', 'high', 'max'], 'claude-opus-5-5': ['low', 'medium', 'high'] };

const s = fakeSettings;

/** What each channel answers. The types come from the contract, so an answer the app could not get does not compile. */
const answers: { [K in Channel]?: (...args: Parameters<IpcInvoke[K]>) => ReturnType<IpcInvoke[K]> | Promise<ReturnType<IpcInvoke[K]>> } = {
  'settings:get': async () => ({ ...s }),
  'settings:setKey': async (...args) => {
    const p = args[0];
    s.keys[p] = true;
    s.models = [
      ...s.models.filter((m) => m.provider !== p),
      ...(FAKE_MODELS[p] ?? ['demo-model']).map((id) => ({ provider: p, id, ...(FAKE_VARIANTS[id] ? { variants: FAKE_VARIANTS[id] } : {}) }))
    ];
    if (!s.activeModel) {
      s.activeModel = formatModelRef(s.models[0]);
    }

    return { settings: { ...s } };
  },
  'settings:connectOllama': async (...args) => {
    s.ollamaUrl = args[0];
    s.models = [...s.models.filter((m) => m.provider !== 'ollama'), { provider: 'ollama', id: 'llama3.2' }];

    return { ...s };
  },
  'settings:clearKey': async (...args) => {
    s.keys[args[0]] = false;
    s.models = s.models.filter((m) => m.provider !== args[0]);
    if (!findModel(s.models, s.activeModel)) {
      s.activeModel = s.models[0] ? formatModelRef(s.models[0]) : '';
    }

    return { ...s };
  },
  'providers:addCustom': async (...args) => {
    const [name, baseUrl, key] = args;
    const cid = `custom-${crypto.randomUUID().slice(0, 12)}`;
    s.customProviders = [...s.customProviders, { id: cid, name, baseUrl }];
    s.keys[cid] = !!key;
    s.models = [...s.models.filter((m) => m.provider !== cid), { provider: cid, id: 'custom-model', variants: ['low', 'high'] }];
    if (!s.activeModel) {
      s.activeModel = formatModelRef(s.models[0]);
    }

    return { settings: { ...s } };
  },
  'providers:removeCustom': async (...args) => {
    const id = args[0];
    s.customProviders = s.customProviders.filter((c) => c.id !== id);
    s.keys[id] = false;
    s.models = s.models.filter((m) => m.provider !== id);
    if (!findModel(s.models, s.activeModel)) {
      s.activeModel = s.models[0] ? formatModelRef(s.models[0]) : '';
    }

    return { ...s };
  },
  'settings:setSearchKey': async (p) => {
    s.search = { ...s.search, keys: { ...s.search.keys, [p]: true } };

    return { ...s };
  },
  'settings:clearSearchKey': async (p) => {
    s.search = { ...s.search, keys: { ...s.search.keys, [p]: false } };

    return { ...s };
  },
  'settings:setSearch': async (patch) => {
    s.search = { ...s.search, ...patch };

    return { ...s };
  },
  'data:usage': async () => ({ history: 38e6, workspaces: 1.2e9, chats: 214 }),
  'data:clear': () => undefined,
  'data:status': async () => null,
  'data:cancel': () => undefined,
  'data:export': async () => {
    const emit = (d: object) => window.dispatchEvent(new CustomEvent('fake:data-progress', { detail: d }));
    const total = 1.24e9;
    emit({ op: 'export', stage: 'running', phase: 'Chats', done: 0, total: 214, bytes: 0, totalBytes: total });
    for (let i = 1; i <= 4; i++) {
      await new Promise((r) => setTimeout(r, 700));
      emit({ op: 'export', stage: 'running', phase: i < 3 ? 'Chats' : 'Workspace files', done: i * 50, total: 214, bytes: (total * i) / 5, totalBytes: total });
    }

    emit({ op: 'export', stage: 'finishing', bytes: total, totalBytes: total });
    await new Promise((r) => setTimeout(r, 1200));

    return { op: 'export', stage: 'done', bytes: 1.1e9, totalBytes: 1.1e9, path: '/Users/you/Downloads/pengy-export-2026-12-22.zip' };
  },
  'data:importPick': async () => ({
    fileName: 'pengy-export-2026-12-22.zip',
    exportedAt: Date.now() - 864e5,
    appVersion: '0.0.1',
    counts: { chats: 214, projects: 12, artifacts: 31, attachments: 18, workspaceFiles: 940, memoryNotes: 6 },
    existingChats: 3,
    bytes: 1.1e9
  }),
  'data:import': async () => ({ op: 'import', stage: 'done', bytes: 1, totalBytes: 1, message: 'Imported 211 chats. Skipped 3 already here.' }),
  'usage:daily': async (...args) => {
    const now = new Date();
    const two = (n: number) => String(n).padStart(2, '0');
    const days = Array.from({ length: args[0] }, (_, i) => {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - args[0] + 1 + i);
      const k = i % 7 === 3 ? 0 : 1 + ((i * 37) % 11);

      return {
        day: `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`,
        input: k * 42_000,
        cached: k * 91_000,
        output: k * 6_500,
        calls: k * 4,
        unreported: 0
      };
    });
    const all = days.reduce((a, d) => ({ input: a.input + d.input, cached: a.cached + d.cached, output: a.output + d.output, calls: a.calls + d.calls }), {
      input: 0,
      cached: 0,
      output: 0,
      calls: 0
    });

    return {
      days,
      models: [
        { provider: 'anthropic', model: 'claude-sonnet-5-5', ...all, unreported: 0 },
        { provider: 'ollama', model: 'llama3', input: 0, cached: 0, output: 0, calls: 3, unreported: 3 }
      ]
    };
  },
  'providers:usage': async (...args) => {
    const target = args[0] as string | undefined;
    const now = Date.now();
    const sample: Record<string, ProviderUsage> = {
      'opencode-go': {
        providerId: 'opencode-go',
        source: 'api',
        updatedAt: now,
        windows: [
          { id: 'rolling', label: '5-hour', period: '5h', unit: 'percent', usedPercent: 18, resetsAt: now + 3 * 3600_000, status: 'ok' },
          { id: 'weekly', label: 'Weekly', period: 'weekly', unit: 'percent', usedPercent: 42, resetsAt: now + 3 * 86_400_000, status: 'ok' },
          { id: 'monthly', label: 'Monthly', period: 'monthly', unit: 'percent', usedPercent: 64, resetsAt: now + 12 * 86_400_000, status: 'ok' }
        ]
      },
      openrouter: {
        providerId: 'openrouter',
        source: 'api',
        updatedAt: now,
        windows: [
          { id: 'credits', label: 'Key credit limit', period: 'total', unit: 'credits', usedPercent: 31, used: 3.1, limit: 10, remaining: 6.9 },
          { id: 'daily', label: 'Daily spend', period: 'daily', unit: 'credits', usedPercent: 8, used: 0.8, limit: 10 }
        ]
      },
      anthropic: {
        providerId: 'anthropic',
        source: 'headers',
        updatedAt: now,
        windows: [
          {
            id: 'tokens',
            label: 'Tokens / min',
            period: 'minute',
            unit: 'tokens',
            usedPercent: 25,
            used: 20_000,
            limit: 80_000,
            remaining: 60_000,
            resetsAt: now + 45_000
          }
        ]
      }
    };
    if (target) {
      return s.keys[target] && sample[target] ? { [target]: sample[target] } : {};
    }

    return Object.fromEntries(Object.entries(sample).filter(([k]) => s.keys[k]));
  },
  'computer:status': async () => ({ supported: true, accessibility: true, screen: false }),
  'computer:openPermission': async () => ({ supported: true, accessibility: true, screen: true }),
  'settings:update': async (...args) => {
    const { helperModels, ...rest } = args[0] as { helperModels?: Partial<typeof s.helperModels> } & Record<string, unknown>;
    Object.assign(s, rest);
    if (helperModels) {
      s.helperModels = { ...s.helperModels, ...helperModels };
    }

    return { ...s };
  },
  'workspace:pick': async () => {
    s.workspace = '/Users/demo/new-project';
    s.recents = [s.workspace, ...s.recents.filter((r) => r !== s.workspace)];

    return { ...s };
  },
  'workspace:set': async (...args) => {
    s.workspace = args[0];

    return { ...s };
  },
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
      const slides: any[] = [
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
    const l = fakeDoc(args[0]);

    return l.find((d) => d.id === args[1]) ?? l[l.length - 1] ?? null;
  },
  'artifacts:save': async (...args) => {
    const d = fakeDoc(args[0]).find((x) => x.id === args[1]);
    if (d && d.kind !== 'doc' && args[3] !== undefined && args[3] !== d.markdown) {
      return { ...d };
    }

    if (d) {
      d.markdown = args[3] === undefined || d.kind !== 'doc' ? args[2] : mergeMarkdown(args[3], args[2], d.markdown);
      d.updatedAt = Date.now();
    }

    return d ? { ...d } : null;
  },
  'artifacts:new': async (...args) => {
    const [tid, what] = args;
    const list = fakeDoc(tid);
    const base = { doc: 'Untitled document', xlsx: 'Untitled spreadsheet', pptx: 'Untitled presentation' }[what]!;
    let title = base;
    for (let n = 2; list.some((d) => d.title === title); n++) {
      title = `${base} ${n}`;
    }

    const id = Math.max(0, ...list.map((d) => d.id)) + 1;
    const row: Artifact = {
      id,
      kind: what === 'doc' ? 'doc' : 'office',
      format: what === 'doc' ? undefined : what,
      title,
      markdown: what === 'doc' ? blankDoc(title) : '',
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
        Uint8Array.from(atob(FIXTURE_BLANK_PPTX), (c) => c.charCodeAt(0))
      );
    } else if (what !== 'doc') {
      fakeOfficeBytes.set(id, (await fake('artifacts:getBytes', [tid, 5])) as Uint8Array);
    }

    return summaryOf(row);
  },
  'artifacts:rename': async (...args) => {
    const row = fakeDoc(args[0]).find((d) => d.id === args[1]);
    if (!row) {
      throw new Error('No such artifact.');
    }

    row.title = String(args[2]).trim();

    return summaryOf(row);
  },
  'artifacts:delete': async (...args) => {
    const list = fakeDoc(args[0]);
    const at = list.findIndex((d) => d.id === args[1]);
    if (at >= 0) {
      list.splice(at, 1);
    }

    return;
  },
  'office:blank': async (...args) => (args[0] === 'pptx' ? Uint8Array.from(atob(FIXTURE_BLANK_PPTX), (c) => c.charCodeAt(0)) : new Uint8Array()),
  'artifacts:getBytes': async (...args) => {
    const saved = fakeOfficeBytes.get(args[1]);
    if (saved) {
      return saved;
    }

    if (args[1] === 3) {
      return ((await fake('files:read', ['q3-review.pptx'])) as { bytes: Uint8Array }).bytes;
    }

    if (args[1] === 5) {
      return Uint8Array.from(atob(FIXTURE_XLSX), (c) => c.charCodeAt(0));
    }

    return null;
  },
  'artifacts:saveBytes': async (...args) => {
    fakeOfficeBytes.set(args[1], args[2]);
    const d = fakeDoc(args[0]).find((x) => x.id === args[1]);
    if (d) {
      d.updatedAt = Date.now();
    }

    return;
  },
  'artifacts:versions': async () => [{ id: 1, version: 1, title: 'Competitor pricing brief', at: Date.now() - 3_600_000, actor: 'persona' }],
  'artifacts:restore': async () => null,
  'comments:list': async (...args) => fakeComments.filter((c) => c.docId === args[1]),
  'comments:add': async (...args) => {
    const c = { id: ++fakeCid, docId: args[1], parentId: null, quote: args[2], body: args[3], author: 'user' as const, resolved: false, createdAt: Date.now() };
    fakeComments.push(c);

    return c;
  },
  'comments:reply': async (...args) => {
    const c = { id: ++fakeCid, docId: 1, parentId: args[1], quote: '', body: args[2], author: 'user' as const, resolved: false, createdAt: Date.now() };
    fakeComments.push(c);

    return c;
  },
  'comments:resolve': async (...args) => {
    fakeComments.forEach((c) => c.id === args[1] && (c.resolved = args[2]));
  },
  'comments:delete': async (...args) => {
    fakeComments = fakeComments.filter((c) => c.id !== args[1] && c.parentId !== args[1]);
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
  'browser:close': () => undefined,
  'browser:bounds': () => undefined,
  'browser:nav': () => undefined,
  'browser:still': async () => '',
  'browser:screenshot': async () => {
    const c = Object.assign(document.createElement('canvas'), { width: 1200, height: 900 });
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#222';
    g.font = 'bold 48px sans-serif';
    g.fillText('Simple, transparent pricing', 280, 140);

    return c.toDataURL('image/png').split(',')[1];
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
  'jobs:output': async () => ({ text: '', next: 0 }),
  'jobs:kill': () => undefined,
  'settings:setContextLimit': async () => fakeSettings,
  'settings:setVariant': async (...args) => {
    const [model, variant] = args;
    s.activeVariants = { ...(s.activeVariants ?? {}) };
    if (variant) {
      s.activeVariants[model] = variant;
    } else {
      delete s.activeVariants[model];
    }

    return { ...s };
  },
  'settings:selectModelVariant': async (...args) => {
    const [model, variant] = args;
    s.activeModel = model;
    s.activeVariants = { ...(s.activeVariants ?? {}) };
    if (variant) {
      s.activeVariants[model] = variant;
    } else {
      delete s.activeVariants[model];
    }

    return { ...s };
  },
  'agent:compact': () => undefined,
  'mcp:list': async () => [...fakeMcp],
  'mcp:reload': async () => [...fakeMcp],
  'mcp:add': async (...args) => {
    const [n, i] = args;
    if (n === 'broken') {
      throw new Error('Could not start the server.');
    }

    const a = i.auth?.type ?? 'none';
    const isUrl = /^https?:/.test(i.target);
    fakeMcp = [
      ...fakeMcp,
      {
        name: n,
        kind: isUrl ? 'url' : 'command',
        target: i.target,
        secretNames: i.secrets.map((x) => x.name),
        auth: a === 'bearer' ? 'header' : a,
        signedIn: a === 'oauth' ? false : undefined,
        needsSignIn: a === 'oauth' ? true : undefined,
        ok: a !== 'oauth',
        tools: a === 'oauth' ? [] : [n + '_search', n + '_read']
      }
    ];

    return [...fakeMcp];
  },
  'mcp:signin': async (...args) => {
    await new Promise((r) => setTimeout(r, 1500));
    fakeMcp = fakeMcp.map((m) =>
      m.name === args[0] ? { ...m, ok: true, needsSignIn: undefined, signedIn: true, tools: [m.name + '_search', m.name + '_read'] } : m
    );

    return [...fakeMcp];
  },
  'mcp:cancelsignin': () => undefined,
  'mcp:signout': async (...args) => {
    fakeMcp = fakeMcp.map((m) => (m.name === args[0] ? { ...m, ok: false, signedIn: false, needsSignIn: true, tools: [] } : m));

    return [...fakeMcp];
  },
  'plugins:state': async () => fakeSnap(),
  'plugins:addMarketplace': async (...args) => {
    await new Promise((r) => setTimeout(r, 900));
    if (/bad/.test(args[0])) {
      throw new Error('No .claude-plugin/marketplace.json in that repository.');
    }

    fakePlugins = {
      ...fakePlugins,
      marketplaces: [
        {
          name: 'official',
          source: args[0],
          description: 'Directory of popular extensions',
          owner: 'Anthropic',
          pluginCount: FAKE_PLUGINS.length,
          updatedAt: Date.now()
        }
      ],
      catalog: FAKE_PLUGINS
    };

    return fakeSnap();
  },
  'plugins:refreshMarketplace': async () => {
    await new Promise((r) => setTimeout(r, 700));
    fakePlugins.marketplaces = fakePlugins.marketplaces.map((m) => ({ ...m, updatedAt: Date.now() }));

    return fakeSnap();
  },
  'plugins:removeMarketplace': async () => {
    fakePlugins = { ...fakePlugins, marketplaces: [], catalog: [] };

    return fakeSnap();
  },
  'plugins:inspect': async (...args) => {
    await new Promise((r) => setTimeout(r, 800));
    const n = String(args[0]).split('@')[0];
    const mcpy = n === 'postgres' || n === 'sentry' || n === 'notion-notes';

    return {
      key: args[0],
      name: n,
      description: FAKE_PLUGINS.find((p) => p.name === n)?.description ?? '',
      version: '1.2.0',
      author: 'Acme',
      homepage: 'https://example.com',
      skills:
        n === 'agent-sdk-dev'
          ? []
          : [
              { name: n + '-guide', description: 'How to work with ' + n + ' the way this team does it.' },
              { name: n + '-checklist', description: 'A short checklist to run before you finish.' }
            ],
      connectors: mcpy
        ? [
            {
              name: n,
              kind: n === 'sentry' ? 'url' : 'command',
              target: n === 'sentry' ? 'https://mcp.sentry.dev/mcp' : 'npx -y @modelcontextprotocol/server-' + n
            }
          ]
        : [],
      unsupported: n === 'agent-sdk-dev' ? ['1 command', '2 agents'] : n === 'pr-review' ? ['hooks'] : [],
      warnings: n === 'agent-sdk-dev' ? ['Nothing in this plugin works in Mempengy yet.'] : [],
      fingerprint: 'fp-' + n
    };
  },
  'plugins:install': async (...args) => {
    await new Promise((r) => setTimeout(r, 600));
    const c = fakePlugins.catalog.find((x) => x.key === args[0]);
    if (!c) {
      throw new Error('No such plugin.');
    }

    fakePlugins.installed = [
      ...fakePlugins.installed.filter((i) => i.key !== args[0]),
      {
        key: c.key,
        name: c.name,
        marketplace: 'official',
        version: c.version,
        enabled: true,
        description: c.description,
        author: c.author,
        installedAt: Date.now(),
        skills: 2,
        connectors: c.name === 'sentry' || c.name === 'postgres' || c.name === 'notion-notes' ? 1 : 0
      }
    ];

    return fakeSnap();
  },
  'plugins:discard': () => undefined,
  'plugins:toggle': async (...args) => {
    fakePlugins.installed = fakePlugins.installed.map((i) => (i.key === args[0] ? { ...i, enabled: args[1] } : i));

    return fakeSnap();
  },
  'plugins:uninstall': async (...args) => {
    fakePlugins.installed = fakePlugins.installed.filter((i) => i.key !== args[0]);

    return fakeSnap();
  },
  'skills:list': async () => [...fakeSkills],
  'skills:toggle': async (...args) => {
    fakeSkills = fakeSkills.map((k) => (k.id === args[0] ? { ...k, enabled: args[1] } : k));

    return [...fakeSkills];
  },
  'skills:read': async (...args) =>
    `---\nname: ${String(args[0]).split(':')[1]}\ndescription: Example\n---\n\n# Steps\n\n1. Gather the facts.\n2. Draft.\n3. Review.\n`,
  'skills:import': async () => [...fakeSkills],
  'skills:create': async (...args) => {
    const [n, d, , w] = args;
    fakeSkills = [...fakeSkills, { id: `${w}:${n}`, dir: n, name: n, description: d, source: w, enabled: true }];

    return [...fakeSkills];
  },
  'skills:remove': async (...args) => {
    fakeSkills = fakeSkills.filter((k) => k.id !== args[0]);

    return [...fakeSkills];
  },
  'skills:reveal': () => undefined,
  'memory:list': async () => fakeMemory,
  'memory:remove': async (...args) => {
    fakeMemory = fakeMemory.filter((n) => n.id !== args[0]);

    return fakeMemory;
  },
  'memory:clear': async () => {
    fakeMemory = [];

    return fakeMemory;
  },
  'profile:set': async (...args) => {
    const p = args[0] as Partial<Profile>;
    s.profile = { ...s.profile, ...p, personaName: (p.personaName ?? s.profile.personaName).trim() || 'Pengy' };

    return { ...s };
  },
  'settings:finishOnboarding': async () => {
    s.onboarded = true;

    return { ...s };
  },
  'settings:restartOnboarding': async () => {
    s.onboarded = false;

    return { ...s };
  },
  'instructions:setGlobal': async (...args) => {
    s.instructions = args[0];

    return { ...s };
  },
  'instructions:project': async () => ({ ...fakeProjectMd }),
  'instructions:saveProject': async (...args) => {
    fakeProjectMd = { ...fakeProjectMd, exists: true, content: args[0] };

    return { ...fakeProjectMd };
  },
  'mcp:remove': async (...args) => {
    fakeMcp = fakeMcp.filter((m) => m.name !== args[0]);

    return [...fakeMcp];
  },
  'threads:list': async () => {
    const sideIds = new Set([...fakeSideChats.values()].flatMap((items) => items.map((item) => item.thread.id)));

    return fakeThreads.filter((t) => !sideIds.has(t.id));
  },
  'threads:search': async (...args) => {
    const q = String(args[0]).toLowerCase().trim();
    if (!q) {
      return [];
    }

    return fakeThreads.flatMap((t) => {
      const it = (fakeItems[t.id] ?? []).find((i) => i.kind === 'user' && i.text.toLowerCase().includes(q));

      return it && it.kind === 'user' ? [{ threadId: t.id, snippet: it.text.slice(0, 120) }] : [];
    });
  },
  'threads:create': async (...args) => {
    const pid = (args[1] as string | null | undefined) ?? null;
    const proj = fakeTree.projects.find((p) => p.id === pid);
    const t: ThreadRow = {
      id: crypto.randomUUID(),
      title: args[0] ?? 'New chat',
      workspace: proj?.folderPath ?? null,
      workspaceId: proj?.workspaceId ?? (args[2] as string | null) ?? null,
      projectId: pid,
      model: s.activeModel,
      mode: proj?.mode ?? (args[3] as ThreadMode | undefined) ?? 'work',
      plan: false,
      huddle: false,
      permission: (args[5] as PermissionMode | undefined) ?? s.permissionMode,
      updatedAt: Date.now()
    };
    fakeThreads = [t, ...fakeThreads];

    return t;
  },
  'threads:move': async (...args) => {
    fakeThreads = fakeThreads.map((t) =>
      t.id === args[0]
        ? {
            ...t,
            projectId: (args[1] as string | null) ?? null,
            workspaceId: fakeTree.projects.find((p) => p.id === (args[1] as string | null))?.workspaceId ?? t.workspaceId
          }
        : t
    );
  },
  'threads:moveWorkspace': async (...args) => {
    fakeThreads = fakeThreads.map((t) => (t.id === args[0] ? { ...t, workspaceId: (args[1] as string | null) ?? null, projectId: null } : t));
  },
  'workspaces:list': async () => ({ workspaces: [...fakeTree.workspaces], projects: [...fakeTree.projects] }),
  'workspaces:create': async (...args) => {
    const w = { id: crypto.randomUUID(), name: String(args[0] || 'Workspace').trim() || 'Workspace', createdAt: Date.now() };
    fakeTree = { ...fakeTree, workspaces: [...fakeTree.workspaces, w] };

    return { workspaces: [...fakeTree.workspaces], projects: [...fakeTree.projects] };
  },
  'workspaces:rename': async (...args) => {
    fakeTree = { ...fakeTree, workspaces: fakeTree.workspaces.map((w) => (w.id === args[0] ? { ...w, name: String(args[1] || w.name).trim() || w.name } : w)) };

    return { workspaces: [...fakeTree.workspaces], projects: [...fakeTree.projects] };
  },
  'workspaces:delete': async (...args) => {
    if (fakeTree.workspaces.length <= 1) {
      throw new Error('Keep at least one workspace.');
    }

    const removed = new Set(fakeTree.projects.filter((p) => p.workspaceId === args[0]).map((p) => p.id));
    fakeThreads = fakeThreads.map((t) => (t.projectId && removed.has(t.projectId) ? { ...t, projectId: null } : t));
    const remaining = fakeTree.workspaces.find((w) => w.id !== args[0])?.id ?? null;
    fakeThreads = fakeThreads.map((t) => (t.workspaceId === args[0] || !t.workspaceId ? { ...t, workspaceId: remaining } : t));
    fakeTree = { workspaces: fakeTree.workspaces.filter((w) => w.id !== args[0]), projects: fakeTree.projects.filter((p) => p.workspaceId !== args[0]) };

    return { workspaces: [...fakeTree.workspaces], projects: [...fakeTree.projects] };
  },
  'projects:create': async (...args) => {
    const [wsId, name, instructions, folderPath, pmode, extra] = args;
    const p: ProjectInfo = {
      id: crypto.randomUUID(),
      workspaceId: wsId,
      name: (name || 'Project').trim() || 'Project',
      instructions: instructions ?? '',
      folderPath: folderPath || null,
      extraFolders: extra ?? [],
      mode: pmode ?? 'work',
      allowedCommands: [],
      createdAt: Date.now()
    };
    fakeTree = { ...fakeTree, projects: [...fakeTree.projects, p] };

    return { workspaces: [...fakeTree.workspaces], projects: [...fakeTree.projects] };
  },
  'projects:missingFolders': async () => [],
  'projects:update': async (...args) => {
    const [id, patch] = args;
    fakeTree = {
      ...fakeTree,
      projects: fakeTree.projects.map((p) =>
        p.id === id ? { ...p, ...patch, folderPath: patch.folderPath !== undefined ? patch.folderPath || null : p.folderPath } : p
      )
    };
    if (patch.workspaceId) {
      fakeThreads = fakeThreads.map((t) => (t.projectId === id ? { ...t, workspaceId: patch.workspaceId! } : t));
    }

    return { workspaces: [...fakeTree.workspaces], projects: [...fakeTree.projects] };
  },
  'projects:delete': async (...args) => {
    fakeThreads = fakeThreads.map((t) => (t.projectId === args[0] ? { ...t, projectId: null } : t));
    fakeTree = { ...fakeTree, projects: fakeTree.projects.filter((p) => p.id !== args[0]) };

    return { workspaces: [...fakeTree.workspaces], projects: [...fakeTree.projects] };
  },
  'projects:pickFolder': async () => '/Users/demo/new-project',
  'projects:activate': async (...args) => {
    const p = fakeTree.projects.find((x) => x.id === args[0]);
    s.workspace = p?.folderPath ?? null;

    return { ...s };
  },
  'threads:setPermission': async (...args) => {
    fakeThreads = fakeThreads.map((t) => (t.id === args[0] ? { ...t, permission: args[1] } : t));
  },
  'threads:setHuddleMode': async (...args) => {
    fakeThreads = fakeThreads.map((t) => (t.id === args[0] ? { ...t, huddle: !!args[1] } : t));
  },
  'threads:setPlan': async (...args) => {
    fakeThreads = fakeThreads.map((t) => (t.id === args[0] ? { ...t, plan: !!args[1] } : t));
  },
  'threads:rename': async (...args) => {
    fakeThreads = fakeThreads.map((t) => (t.id === args[0] ? { ...t, title: args[1] } : t));
  },
  'threads:delete': async (...args) => {
    fakeThreads = fakeThreads.filter((t) => t.id !== args[0]);
    for (const [parentId, items] of fakeSideChats) {
      fakeSideChats.set(
        parentId,
        items.filter((item) => item.thread.id !== args[0])
      );
    }

    return;
  },
  'threads:load': async (...args) => [...(fakeItems[args[0]] ?? [])],
  'threads:export': async () => null,
  'huddle:get': async () => null,
  'huddle:focus': async () => null,
  'huddle:replying': async () => [],
  'hats:list': async () => PRESET_HATS,
  'teams:list': async () => [],
  'huddle:names': async () => ({ m1: 'Critic', m2: 'CFO' }),
  'chat:attach': async () => [],
  'chat:snapshot': async (...args) => fakeSnapshot(args[0]),
  'threads:rewindPreview': async () => ({
    recorded: true,
    files: [
      { path: 'hello.txt', status: 'D' },
      { path: 'research/notes.md', status: 'M' }
    ]
  }),
  'files:turnChange': async (...args) => ({ path: args[3], status: 'M', before: 'one\ntwo\n', after: 'one\n2\n' }),
  'threads:rewind': async (...args) => {
    const [tid, userIndex] = args;
    const items = fakeItems[tid] ?? [];
    let seen = 0;
    const idx = items.findIndex((it) => it.kind === 'user' && seen++ === userIndex);
    if (idx === -1) {
      throw new Error('Message not found.');
    }

    const u = items[idx] as Extract<(typeof items)[number], { kind: 'user' }>;
    fakeItems[tid] = items.slice(0, idx);

    return { text: u.text, attachments: u.attachments };
  },
  'threads:fork': async (...args) => {
    const [tid, userIndex] = args;
    const src = fakeThreads.find((t) => t.id === tid);
    if (!src) {
      throw new Error('Conversation not found.');
    }

    const items = fakeItems[tid] ?? [];
    let cut = items.length;
    if (userIndex !== undefined) {
      let seen = 0;
      const curIdx = items.findIndex((it) => it.kind === 'user' && seen++ === userIndex);
      if (curIdx === -1) {
        throw new Error('Message not found.');
      }

      cut = curIdx;
    }

    const forked: ThreadRow = {
      ...src,
      id: crypto.randomUUID(),
      title: src.title.endsWith(' (fork)') ? src.title : `${src.title} (fork)`,
      parentId: tid,
      updatedAt: Date.now()
    };
    fakeItems[forked.id] = items.slice(0, cut).map((x) => ({ ...x }));
    fakeThreads = [forked, ...fakeThreads];

    return forked;
  },
  'threads:createSideChat': async (...args) => {
    const [tid, userIndex, source] = args;
    const src = fakeThreads.find((t) => t.id === tid);
    if (!src) {
      throw new Error('Conversation not found.');
    }

    const items = fakeItems[tid] ?? [];
    if (userIndex !== undefined && !items.filter((it) => it.kind === 'user')[userIndex]) {
      throw new Error('The selected conversation point is no longer available.');
    }

    const thread: ThreadRow = { ...src, id: crypto.randomUUID(), title: `Side chat · ${source.label.slice(0, 42)}`, parentId: tid, updatedAt: Date.now() };
    fakeItems[thread.id] = [];
    const info = { thread, source };
    fakeSideChats.set(tid, [info, ...(fakeSideChats.get(tid) ?? [])]);
    fakeThreads = [thread, ...fakeThreads];

    return thread;
  },
  'sideChats:list': async (...args) => [...(fakeSideChats.get(args[0]) ?? [])],
  'agent:send': async (...args) => {
    fakeSend(args[0], args[1]);
  },
  'agent:resume': async (...args) => {
    fakeResume(args[0], args[1]);
  },
  'attachments:add': async (...args) => ({
    id: crypto.randomUUID(),
    name: args[0],
    kind: String(args[1]).startsWith('image/') ? 'image' : 'text',
    mime: args[1],
    size: args[2].byteLength
  }),
  'attachments:data': async () => null,
  'attachments:remove': () => undefined,
  'agent:answer': async (...args) => {
    fakeAnswer(args[0], args[1], args[2]);
  },
  'agent:stop': async (...args) => {
    fakeStop(args[0]);
  },
  'queue:add': async (...args) => fakeQueue('add', args[0], args[1], args[2]),
  'queue:remove': async (...args) => {
    fakeQueue('remove', args[0], args[1]);
  },
  'queue:sendNow': async (...args) => {
    fakeQueue('sendNow', args[0], args[1]);
  },
  'queue:clear': async (...args) => {
    fakeQueue('clear', args[0]);
  },
  'queue:resume': async (...args) => {
    fakeQueue('resume', args[0]);
  }
};

/** Answers one call. A channel with no answer fails, so a missing one is seen instead of looking like an empty result. */
export async function fake<K extends Channel>(ch: K, args: Parameters<IpcInvoke[K]>): Promise<Awaited<ReturnType<IpcInvoke[K]>>> {
  const answer = answers[ch];
  if (!answer) {
    throw new Error(`The browser preview has no answer for "${ch}".`);
  }

  return await answer(...args);
}
