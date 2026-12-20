import { signal } from '@preact/signals'
import type { Channel, IpcInvoke, ModelEntry, ProjectInfo, ProjectPatch, ProviderId, PublicSettings, SideChatInfo, SideChatSource, ThreadRow, WorkspaceTree } from '../../shared/ipc'
import { PROVIDERS } from '../../shared/ipc'
import { threads as mockThreads } from './mock'
import { fakeAnswer, fakeItems, fakeSnapshot, fakeQueue, fakeResume, fakeSend, fakeStop } from './fakeAgent'

export const settings = signal<PublicSettings | null>(null)
export const threads = signal<ThreadRow[]>([])
export const activeId = signal<string | null>(null)
export const workspaceTree = signal<WorkspaceTree>({ workspaces: [], projects: [] })
export const activeWorkspaceId = signal<string | null>(typeof localStorage !== 'undefined' ? localStorage.getItem('pengy.activeWorkspaceId') : null)
export const activeProjectId = signal<string | null>(null)
export const draftText = signal<string>(typeof localStorage !== 'undefined' ? localStorage.getItem('pengy.draftText') ?? '' : '')
export const draftProjectId = signal<string | null>(typeof localStorage !== 'undefined' ? localStorage.getItem('pengy.draftProjectId') : null)
export const collapsedProjects = signal<Record<string, boolean>>((() => {
  try {
    return JSON.parse((typeof localStorage !== 'undefined' && localStorage.getItem('pengy.collapsedProjects')) || '{}')
  } catch {
    return {}
  }
})())
export const settingsOpen = signal(false)
export const settingsTab = signal<'providers' | 'models' | 'plugins' | 'connectors' | 'skills' | 'memory' | 'instructions' | 'advanced'>('providers')
export const appPage = signal<'chat' | 'plugins'>('chat')
export const pluginSection = signal<'discover' | 'installed' | 'connectors' | 'skills'>('discover')
export const notice = signal<string | null>(null)

// --- Backend: the Electron bridge, or an in-memory stand-in so the UI is usable in a plain browser tab. ---
const fakeSettings: PublicSettings = {
  keys: Object.fromEntries(PROVIDERS.map((p) => [p.id, false])) as Record<string, boolean>,
  ollamaUrl: 'http://127.0.0.1:11434',
  customProviders: [],
  models: [],
  activeModel: '',
  workspace: '/Users/demo/pengy-harness',
  recents: ['/Users/demo/pengy-harness', '/Users/demo/notes'],
  contextLimits: {},
  activeVariants: {},
  permissionMode: 'ask',
  sandbox: { enabled: true, network: false },
  sandboxAvailable: true,
  sandboxLabel: 'macOS Seatbelt',
  search: { provider: 'duckduckgo', searxngUrl: '', keys: { duckduckgo: false, brave: false, tavily: false, exa: false, searxng: false } },
  instructions: '',
  encryptionAvailable: true
}
const FAKE_PLUGINS = [
  ['pr-review', 'Review pull requests the way your team does', 'development', 'Acme', '1.2.0'],
  ['postgres', 'Query and explore PostgreSQL databases', 'database', 'Supabase', '0.9.1'],
  ['sentry', 'Look into errors and releases in Sentry', 'monitoring', 'Sentry', '2.0.0'],
  ['notion-notes', 'Search and write pages in Notion', 'productivity', 'Notion', '1.0.3'],
  ['figma-handoff', 'Pull design details from Figma into code', 'design', 'Figma', '1.4.0'],
  ['security-scan', 'Audit dependencies and flag known vulnerabilities', 'security', 'Snyk', '3.1.0'],
  ['deploy-helper', 'Plan and check deployments', 'deployment', 'Acme', '0.5.0'],
  ['agent-sdk-dev', 'Commands and agents for building with the Agent SDK', 'development', 'Anthropic', '1.0.0']
].map(([name, description, category, author, version]) => ({ key: `${name}@official`, name, displayName: undefined, marketplace: 'official', description, category, author, version, installed: false, updateAvailable: false }))
let fakePlugins: any = { marketplaces: [], catalog: [], installed: [] }
const fakeSnap = () => ({ marketplaces: [...fakePlugins.marketplaces], catalog: fakePlugins.catalog.map((c: any) => ({ ...c, installed: fakePlugins.installed.some((i: any) => i.key === c.key), unsupported: c.name === 'deploy-helper' ? 'Hosted outside GitHub, which Pengy cannot fetch yet.' : undefined })), installed: [...fakePlugins.installed] })
let fakeMemory: { id: number; text: string; at: number }[] = [{ id: 1, text: 'Prefers short answers, British English', at: Date.now() - 86400000 }, { id: 2, text: 'Works in the finance team at Acme', at: Date.now() - 3600000 }]
let fakeMcp: any[] = []
let fakeSkills: any[] = [
  { id: 'user:weekly-report', dir: 'weekly-report', name: 'weekly-report', description: 'Use when the user asks for a weekly status report: lead with wins, then risks, then next steps.', source: 'user', enabled: true },
  { id: 'user:brand-voice', dir: 'brand-voice', name: 'brand-voice', description: 'Write in our brand voice: plain, warm, no jargon. Use for any customer-facing copy.', source: 'user', enabled: false },
  { id: 'project:release-notes', dir: 'release-notes', name: 'release-notes', description: 'Turn merged pull requests into release notes in the format this repository uses.', source: 'project', enabled: true }
]
let fakeProjectMd = { path: '/Users/demo/pengy-harness/AGENTS.md', exists: true, content: 'Use TypeScript strict mode.\nPrefer small, focused commits.\n' }
let fakeComments: any[] = []
let fakeCid = 0
const fakeDocs: Record<string, any[]> = {}
const fakeDoc = (thread: string) =>
  (fakeDocs[thread] ??= [
    { id: 1, title: 'Competitor pricing brief', markdown: '# Competitor pricing brief\n\nQ4 snapshot of team-plan pricing.\n\n## Key findings\n\n- Acme raised prices 12%\n- Globex added a free tier\n', version: 2, updatedAt: Date.now() - 5000 },
    { id: 2, title: 'Launch checklist', markdown: '# Launch checklist\n\n- Pricing page\n- Announcement email\n', version: 1, updatedAt: Date.now() - 9000 }
  ])
let fakeTree: WorkspaceTree = {
  workspaces: [{ id: 'ws-personal', name: 'Personal', createdAt: Date.now() - 86_400_000 }],
  projects: [
    { id: 'proj-demo', workspaceId: 'ws-personal', name: 'pengy-harness', instructions: '', folderPath: '/Users/demo/pengy-harness', createdAt: Date.now() - 86_400_000 },
    { id: 'proj-notes', workspaceId: 'ws-personal', name: 'Research notes', instructions: 'Keep summaries concise.', folderPath: null, createdAt: Date.now() - 43_200_000 }
  ]
}
let fakeThreads: ThreadRow[] = mockThreads.map((t, i) => ({ id: t.id, title: t.title, workspace: fakeSettings.workspace, workspaceId: 'ws-personal', projectId: i === 0 ? 'proj-demo' : i === 1 ? 'proj-notes' : null, model: fakeSettings.activeModel, updatedAt: Date.now() - i * 3_600_000 }))
const fakeSideChats = new Map<string, SideChatInfo[]>()

const FAKE_MODELS: Partial<Record<ProviderId, string[]>> = { anthropic: ['claude-opus-5-5', 'claude-sonnet-5-5'], 'opencode-go': ['glm-5.3', 'deepseek-v4-pro'], opencode: ['big-pickle'] }
const FAKE_VARIANTS: Record<string, string[]> = { 'glm-5.3': ['low', 'high', 'max'], 'claude-opus-5-5': ['low', 'medium', 'high'] }

async function fake(ch: Channel, args: unknown[]): Promise<any> {
  const s = fakeSettings
  switch (ch) {
    case 'settings:get': return { ...s }
    case 'settings:setKey': {
      const p = args[0] as ProviderId
      s.keys[p] = true
      s.models = [...s.models.filter((m) => m.provider !== p), ...(FAKE_MODELS[p] ?? ['demo-model']).map((id) => ({ provider: p, id, ...(FAKE_VARIANTS[id] ? { variants: FAKE_VARIANTS[id] } : {}) }))]
      if (!s.activeModel) s.activeModel = `${s.models[0].provider}:${s.models[0].id}`
      return { ...s }
    }
    case 'settings:connectOllama': s.ollamaUrl = args[0] as string; s.models = [...s.models.filter((m) => m.provider !== 'ollama'), { provider: 'ollama', id: 'llama3.2' }]; return { ...s }
    case 'settings:clearKey': s.keys[args[0] as ProviderId] = false; s.models = s.models.filter((m) => m.provider !== args[0]); if (!s.models.some((m) => `${m.provider}:${m.id}` === s.activeModel)) s.activeModel = s.models[0] ? `${s.models[0].provider}:${s.models[0].id}` : ''; return { ...s }
    case 'providers:addCustom': {
      const [name, baseUrl, key] = args as [string, string, string]
      const cid = `custom-${crypto.randomUUID().slice(0, 12)}`
      s.customProviders = [...s.customProviders, { id: cid, name, baseUrl }]
      s.keys[cid] = !!key
      s.models = [...s.models.filter((m) => m.provider !== cid), { provider: cid, id: 'custom-model', variants: ['low', 'high'] }]
      if (!s.activeModel) s.activeModel = `${s.models[0].provider}:${s.models[0].id}`
      return { ...s }
    }
    case 'providers:removeCustom': {
      const id = args[0] as string
      s.customProviders = s.customProviders.filter((c) => c.id !== id)
      s.keys[id] = false
      s.models = s.models.filter((m) => m.provider !== id)
      if (!s.models.some((m) => `${m.provider}:${m.id}` === s.activeModel)) s.activeModel = s.models[0] ? `${s.models[0].provider}:${s.models[0].id}` : ''
      return { ...s }
    }
    case 'settings:update': Object.assign(s, args[0]); return { ...s }
    case 'workspace:pick': s.workspace = '/Users/demo/new-project'; s.recents = [s.workspace, ...s.recents.filter((r) => r !== s.workspace)]; return { ...s }
    case 'workspace:set': s.workspace = args[0] as string; return { ...s }
    case 'files:tree': return [{ path: 'research', name: 'research', dir: true, depth: 0 }, { path: 'research/notes.md', name: 'notes.md', dir: false, depth: 1 }, { path: 'hello.txt', name: 'hello.txt', dir: false, depth: 0 }, { path: 'q3-review.pptx', name: 'q3-review.pptx', dir: false, depth: 0 }, { path: 'summary.docx', name: 'summary.docx', dir: false, depth: 0 }]
    case 'files:read': {
      const path = args[0] as string
      if (/\.pptx$/.test(path)) {
        const { buildDeck } = await import('../../main/agent/pptx')
        const slides: any[] = [
          { layout: 'title', title: 'Q3 Business Review', subtitle: 'Growth, risks and the plan for Q4' },
          { layout: 'bullets', title: 'Revenue grew 18% on strong renewals', subtitle: 'Q3 compared with Q2', bullets: ['Renewals up 22%, led by enterprise accounts', '  Three accounts expanded seats by more than 40%', 'New logo sales were flat against plan', 'Churn fell to 2.1%, the lowest in two years'] },
          { layout: 'two_column', title: 'What went well and what did not', leftTitle: 'Wins', left: ['Launched the new tier on time', 'Support response time halved'], rightTitle: 'Risks', right: ['Hiring is behind plan', 'Pricing pressure in APAC'] },
          { layout: 'table', title: 'APAC grew fastest but is the smallest region', rows: [['Region', 'Revenue', 'Growth'], ['EMEA', '$4.2M', '12%'], ['Americas', '$6.8M', '15%'], ['APAC', '$3.1M', '24%']] },
          { layout: 'chart', title: 'Revenue rose every month of the quarter', chart: { type: 'column', labels: ['Jul', 'Aug', 'Sep'], series: [{ name: 'Revenue ($M)', values: [4.1, 4.6, 5.4] }] } },
          { layout: 'chart', title: 'Enterprise is over half of revenue', chart: { type: 'doughnut', labels: ['Enterprise', 'Mid-market', 'SMB'], series: [{ name: 'Share', values: [54, 30, 16] }] } },
          { layout: 'quote', quote: 'The new tier paid for itself in the first month.', attribution: 'VP Operations, a customer' },
          { layout: 'closing', title: 'Thank you', subtitle: 'Questions?' }
        ]
        const bytes = new Uint8Array((await buildDeck({ theme: 'clean', slides }, 'arraybuffer')) as unknown as ArrayBuffer)
        return { name: path, size: bytes.length, mtime: 1, bytes }
      }
      const { writeDocx } = await import('../../main/agent/documents')
      const bytes = (await writeDocx('# Quarterly summary\n\nRevenue grew **18%** on strong renewals.\n\n## Highlights\n\n- Renewals up 22%\n- Churn at 2.1%\n\n| Region | Revenue |\n| --- | --- |\n| EMEA | $4.2M |\n| APAC | $3.1M |', 'uint8array')) as unknown as Uint8Array
      return { name: path, size: bytes.length, mtime: 1, bytes }
    }
    case 'files:open': case 'files:reveal': return
    case 'files:changes': return [{ path: 'hello.txt', status: 'A', before: '', after: 'hi from pengy\n' }, { path: 'research/notes.md', status: 'M', before: 'one\ntwo\nthree\n', after: 'one\n2\nthree\nfour\n' }]
    case 'artifacts:list': return fakeDoc(args[0] as string).map(({ markdown, ...d }) => d)
    case 'artifacts:get': { const l = fakeDoc(args[0] as string); return l.find((d) => d.id === args[1]) ?? l[l.length - 1] ?? null }
    case 'artifacts:save': { const d = fakeDoc(args[0] as string).find((x) => x.id === args[1]); if (d) { d.markdown = args[2] as string; d.updatedAt = Date.now() } return }
    case 'artifacts:versions': return [{ id: 1, version: 1, title: 'Competitor pricing brief', at: Date.now() - 3_600_000 }]
    case 'artifacts:restore': return null
    case 'comments:list': return fakeComments.filter((c) => c.docId === args[1])
    case 'comments:add': { const c = { id: ++fakeCid, docId: args[1] as number, parentId: null, quote: args[2] as string, body: args[3] as string, author: 'user' as const, resolved: false, createdAt: Date.now() }; fakeComments.push(c); return c }
    case 'comments:reply': { const c = { id: ++fakeCid, docId: 1, parentId: args[1] as number, quote: '', body: args[2] as string, author: 'user' as const, resolved: false, createdAt: Date.now() }; fakeComments.push(c); return c }
    case 'comments:resolve': fakeComments.forEach((c) => c.id === args[1] && (c.resolved = args[2] as boolean)); return
    case 'comments:delete': fakeComments = fakeComments.filter((c) => c.id !== args[1] && c.parentId !== args[1]); return
    case 'browser:open': return { id: args[1] as string, threadId: args[0] as string, url: (args[2] as string) ?? '', title: '', loading: false, canBack: false, canForward: false, busy: false, controlled: false }
    case 'browser:control': case 'browser:close': case 'browser:bounds': case 'browser:nav': return
    case 'browser:navigate': return args[1] as string
    case 'jobs:list': return []
    case 'jobs:output': return { text: '', next: 0 }
    case 'jobs:kill': return
    case 'settings:setContextLimit': return fakeSettings
    case 'settings:setVariant': {
      const [model, variant] = args as [string, string]
      s.activeVariants = { ...(s.activeVariants ?? {}) }
      if (variant) s.activeVariants[model] = variant
      else delete s.activeVariants[model]
      return { ...s }
    }
    case 'settings:selectModelVariant': {
      const [model, variant] = args as [string, string]
      s.activeModel = model
      s.activeVariants = { ...(s.activeVariants ?? {}) }
      if (variant) s.activeVariants[model] = variant
      else delete s.activeVariants[model]
      return { ...s }
    }
    case 'agent:compact': return
    case 'mcp:list': case 'mcp:reload': return [...fakeMcp]
    case 'mcp:add': {
      const [n, i] = args as [string, { target: string; secrets: { name: string }[]; auth?: { type: string } }]
      if (n === 'broken') throw new Error('Could not start the server.')
      const a = i.auth?.type ?? 'none'
      const isUrl = /^https?:/.test(i.target)
      fakeMcp = [...fakeMcp, { name: n, kind: isUrl ? 'url' : 'command', target: i.target, secretNames: i.secrets.map((x) => x.name), auth: a === 'bearer' ? 'header' : a, signedIn: a === 'oauth' ? false : undefined, needsSignIn: a === 'oauth' ? true : undefined, ok: a !== 'oauth', tools: a === 'oauth' ? [] : [n + '_search', n + '_read'] }]
      return [...fakeMcp]
    }
    case 'mcp:signin': { await new Promise((r) => setTimeout(r, 1500)); fakeMcp = fakeMcp.map((m) => (m.name === args[0] ? { ...m, ok: true, needsSignIn: undefined, signedIn: true, tools: [m.name + '_search', m.name + '_read'] } : m)); return [...fakeMcp] }
    case 'mcp:cancelsignin': return
    case 'mcp:signout': fakeMcp = fakeMcp.map((m) => (m.name === args[0] ? { ...m, ok: false, signedIn: false, needsSignIn: true, tools: [] } : m)); return [...fakeMcp]
    case 'plugins:state': return fakeSnap()
    case 'plugins:addMarketplace': {
      await new Promise((r) => setTimeout(r, 900))
      if (/bad/.test(args[0] as string)) throw new Error('No .claude-plugin/marketplace.json in that repository.')
      fakePlugins = { ...fakePlugins, marketplaces: [{ name: 'official', source: args[0] as string, description: 'Directory of popular extensions', owner: 'Anthropic', pluginCount: FAKE_PLUGINS.length, updatedAt: Date.now() }], catalog: FAKE_PLUGINS }
      return fakeSnap()
    }
    case 'plugins:refreshMarketplace': await new Promise((r) => setTimeout(r, 700)); fakePlugins.marketplaces = fakePlugins.marketplaces.map((m: any) => ({ ...m, updatedAt: Date.now() })); return fakeSnap()
    case 'plugins:removeMarketplace': fakePlugins = { ...fakePlugins, marketplaces: [], catalog: [] }; return fakeSnap()
    case 'plugins:inspect': {
      await new Promise((r) => setTimeout(r, 800))
      const n = String(args[0]).split('@')[0]
      const mcpy = n === 'postgres' || n === 'sentry' || n === 'notion-notes'
      return { key: args[0], name: n, description: FAKE_PLUGINS.find((p) => p.name === n)?.description ?? '', version: '1.2.0', author: 'Acme', homepage: 'https://example.com', skills: n === 'agent-sdk-dev' ? [] : [{ name: n + '-guide', description: 'How to work with ' + n + ' the way this team does it.' }, { name: n + '-checklist', description: 'A short checklist to run before you finish.' }], connectors: mcpy ? [{ name: n, kind: n === 'sentry' ? 'url' : 'command', target: n === 'sentry' ? 'https://mcp.sentry.dev/mcp' : 'npx -y @modelcontextprotocol/server-' + n }] : [], unsupported: n === 'agent-sdk-dev' ? ['1 command', '2 agents'] : n === 'pr-review' ? ['hooks'] : [], warnings: n === 'agent-sdk-dev' ? ['Nothing in this plugin works in Pengy yet.'] : [], fingerprint: 'fp-' + n }
    }
    case 'plugins:install': { await new Promise((r) => setTimeout(r, 600)); const c = fakePlugins.catalog.find((x: any) => x.key === args[0]); fakePlugins.installed = [...fakePlugins.installed.filter((i: any) => i.key !== args[0]), { key: c.key, name: c.name, marketplace: 'official', version: c.version, enabled: true, description: c.description, author: c.author, installedAt: Date.now(), skills: 2, connectors: c.name === 'sentry' || c.name === 'postgres' || c.name === 'notion-notes' ? 1 : 0 }]; return fakeSnap() }
    case 'plugins:discard': return
    case 'plugins:toggle': fakePlugins.installed = fakePlugins.installed.map((i: any) => (i.key === args[0] ? { ...i, enabled: args[1] } : i)); return fakeSnap()
    case 'plugins:uninstall': fakePlugins.installed = fakePlugins.installed.filter((i: any) => i.key !== args[0]); return fakeSnap()
    case 'skills:list': return [...fakeSkills]
    case 'skills:toggle': fakeSkills = fakeSkills.map((k) => (k.id === args[0] ? { ...k, enabled: args[1] } : k)); return [...fakeSkills]
    case 'skills:read': return `---\nname: ${String(args[0]).split(':')[1]}\ndescription: Example\n---\n\n# Steps\n\n1. Gather the facts.\n2. Draft.\n3. Review.\n`
    case 'skills:import': return [...fakeSkills]
    case 'skills:create': { const [n, d, , w] = args as [string, string, string, string]; fakeSkills = [...fakeSkills, { id: `${w}:${n}`, dir: n, name: n, description: d, source: w, enabled: true }]; return [...fakeSkills] }
    case 'skills:remove': fakeSkills = fakeSkills.filter((k) => k.id !== args[0]); return [...fakeSkills]
    case 'skills:reveal': return
    case 'memory:list': return fakeMemory
    case 'memory:remove': fakeMemory = fakeMemory.filter((n) => n.id !== args[0]); return fakeMemory
    case 'memory:clear': fakeMemory = []; return fakeMemory
    case 'instructions:setGlobal': s.instructions = args[0] as string; return { ...s }
    case 'instructions:project': return { ...fakeProjectMd }
    case 'instructions:saveProject': fakeProjectMd = { ...fakeProjectMd, exists: true, content: args[0] as string }; return { ...fakeProjectMd }
    case 'mcp:remove': fakeMcp = fakeMcp.filter((m) => m.name !== args[0]); return [...fakeMcp]
    case 'threads:list': {
      const sideIds = new Set([...fakeSideChats.values()].flatMap((items) => items.map((item) => item.thread.id)))
      return fakeThreads.filter((t) => !sideIds.has(t.id))
    }
    case 'threads:create': { const pid = (args[1] as string | null | undefined) ?? null; const proj = fakeTree.projects.find((p) => p.id === pid); const t: ThreadRow = { id: crypto.randomUUID(), title: (args[0] as string) ?? 'New chat', workspace: proj?.folderPath ?? null, workspaceId: proj?.workspaceId ?? (args[2] as string | null) ?? null, projectId: pid, model: s.activeModel, updatedAt: Date.now() }; fakeThreads = [t, ...fakeThreads]; return t }
    case 'threads:move': fakeThreads = fakeThreads.map((t) => (t.id === args[0] ? { ...t, projectId: (args[1] as string | null) ?? null, workspaceId: fakeTree.projects.find((p) => p.id === (args[1] as string | null))?.workspaceId ?? t.workspaceId } : t)); return
    case 'threads:moveWorkspace': fakeThreads = fakeThreads.map((t) => (t.id === args[0] ? { ...t, workspaceId: (args[1] as string | null) ?? null, projectId: null } : t)); return
    case 'workspaces:list': return { workspaces: [...fakeTree.workspaces], projects: [...fakeTree.projects] }
    case 'workspaces:create': { const w = { id: crypto.randomUUID(), name: String(args[0] || 'Workspace').trim() || 'Workspace', createdAt: Date.now() }; fakeTree = { ...fakeTree, workspaces: [...fakeTree.workspaces, w] }; return { workspaces: [...fakeTree.workspaces], projects: [...fakeTree.projects] } }
    case 'workspaces:rename': fakeTree = { ...fakeTree, workspaces: fakeTree.workspaces.map((w) => (w.id === args[0] ? { ...w, name: String(args[1] || w.name).trim() || w.name } : w)) }; return { workspaces: [...fakeTree.workspaces], projects: [...fakeTree.projects] }
    case 'workspaces:delete': {
      if (fakeTree.workspaces.length <= 1) throw new Error('Keep at least one workspace.')
      const removed = new Set(fakeTree.projects.filter((p) => p.workspaceId === args[0]).map((p) => p.id))
      fakeThreads = fakeThreads.map((t) => (t.projectId && removed.has(t.projectId) ? { ...t, projectId: null } : t))
      const remaining = fakeTree.workspaces.find((w) => w.id !== args[0])?.id ?? null
      fakeThreads = fakeThreads.map((t) => (t.workspaceId === args[0] || !t.workspaceId ? { ...t, workspaceId: remaining } : t))
      fakeTree = { workspaces: fakeTree.workspaces.filter((w) => w.id !== args[0]), projects: fakeTree.projects.filter((p) => p.workspaceId !== args[0]) }
      return { workspaces: [...fakeTree.workspaces], projects: [...fakeTree.projects] }
    }
    case 'projects:create': { const [wsId, name, instructions, folderPath] = args as [string, string, string?, string?]; const p: ProjectInfo = { id: crypto.randomUUID(), workspaceId: wsId, name: (name || 'Project').trim() || 'Project', instructions: instructions ?? '', folderPath: folderPath || null, createdAt: Date.now() }; fakeTree = { ...fakeTree, projects: [...fakeTree.projects, p] }; return { workspaces: [...fakeTree.workspaces], projects: [...fakeTree.projects] } }
    case 'projects:update': { const [id, patch] = args as [string, ProjectPatch]; fakeTree = { ...fakeTree, projects: fakeTree.projects.map((p) => (p.id === id ? { ...p, ...patch, folderPath: patch.folderPath !== undefined ? patch.folderPath || null : p.folderPath } : p)) }; if (patch.workspaceId) fakeThreads = fakeThreads.map((t) => (t.projectId === id ? { ...t, workspaceId: patch.workspaceId! } : t)); return { workspaces: [...fakeTree.workspaces], projects: [...fakeTree.projects] } }
    case 'projects:delete': fakeThreads = fakeThreads.map((t) => (t.projectId === args[0] ? { ...t, projectId: null } : t)); fakeTree = { ...fakeTree, projects: fakeTree.projects.filter((p) => p.id !== args[0]) }; return { workspaces: [...fakeTree.workspaces], projects: [...fakeTree.projects] }
    case 'projects:pickFolder': return '/Users/demo/new-project'
    case 'projects:activate': { const p = fakeTree.projects.find((x) => x.id === args[0]); s.workspace = p?.folderPath ?? null; return { ...s } }
    case 'threads:rename': fakeThreads = fakeThreads.map((t) => (t.id === args[0] ? { ...t, title: args[1] as string } : t)); return
    case 'threads:delete': {
      fakeThreads = fakeThreads.filter((t) => t.id !== args[0])
      for (const [parentId, items] of fakeSideChats) fakeSideChats.set(parentId, items.filter((item) => item.thread.id !== args[0]))
      return
    }
    case 'threads:load': return [...(fakeItems[args[0] as string] ?? [])]
    case 'chat:attach': return []
    case 'chat:snapshot': return fakeSnapshot(args[0] as string)
    case 'threads:rewind': {
      const [tid, userIndex] = args as [string, number]
      const items = fakeItems[tid] ?? []
      let seen = 0
      const idx = items.findIndex((it) => it.kind === 'user' && seen++ === userIndex)
      if (idx === -1) throw new Error('Message not found.')
      const u = items[idx] as Extract<typeof items[number], { kind: 'user' }>
      fakeItems[tid] = items.slice(0, idx)
      return { text: u.text, attachments: u.attachments }
    }
    case 'threads:fork': {
      const [tid, userIndex] = args as [string, number | undefined]
      const src = fakeThreads.find((t) => t.id === tid)
      if (!src) throw new Error('Conversation not found.')
      const items = fakeItems[tid] ?? []
      let cut = items.length
      if (userIndex !== undefined) {
        let seen = 0
        const curIdx = items.findIndex((it) => it.kind === 'user' && seen++ === userIndex)
        if (curIdx === -1) throw new Error('Message not found.')
        cut = curIdx
      }
      const forked: ThreadRow = { ...src, id: crypto.randomUUID(), title: src.title.endsWith(' (fork)') ? src.title : `${src.title} (fork)`, parentId: tid, updatedAt: Date.now() }
      fakeItems[forked.id] = items.slice(0, cut).map((x) => ({ ...x }))
      fakeThreads = [forked, ...fakeThreads]
      return forked
    }
    case 'threads:createSideChat': {
      const [tid, userIndex, source] = args as [string, number | undefined, SideChatSource]
      const src = fakeThreads.find((t) => t.id === tid)
      if (!src) throw new Error('Conversation not found.')
      const items = fakeItems[tid] ?? []
      if (userIndex !== undefined && !items.filter((it) => it.kind === 'user')[userIndex]) throw new Error('The selected conversation point is no longer available.')
      const thread: ThreadRow = { ...src, id: crypto.randomUUID(), title: `Side chat · ${source.label.slice(0, 42)}`, parentId: tid, updatedAt: Date.now() }
      fakeItems[thread.id] = []
      const info = { thread, source }
      fakeSideChats.set(tid, [info, ...(fakeSideChats.get(tid) ?? [])])
      fakeThreads = [thread, ...fakeThreads]
      return thread
    }
    case 'sideChats:list': return [...(fakeSideChats.get(args[0] as string) ?? [])]
    case 'agent:send': fakeSend(args[0] as string, args[1] as string); return
    case 'agent:resume': fakeResume(args[0] as string, args[1] as any); return
    case 'attachments:add': return { id: crypto.randomUUID(), name: args[0] as string, kind: String(args[1]).startsWith('image/') ? 'image' : 'text', mime: args[1] as string, size: (args[2] as Uint8Array).byteLength }
    case 'attachments:data': return null
    case 'attachments:remove': return
    case 'agent:answer': fakeAnswer(args[0] as string, args[1] as string, args[2] as any); return
    case 'agent:stop': fakeStop(args[0] as string); return
    case 'queue:add': return fakeQueue('add', args[0] as string, args[1] as string, args[2] as any)
    case 'queue:remove': fakeQueue('remove', args[0] as string, args[1] as string); return
    case 'queue:clear': fakeQueue('clear', args[0] as string); return
    case 'queue:resume': fakeQueue('resume', args[0] as string); return
    default: return undefined
  }
}

export function invoke<K extends Channel>(ch: K, ...args: Parameters<IpcInvoke[K]>): Promise<Awaited<ReturnType<IpcInvoke[K]>>> {
  return window.pengy ? window.pengy.invoke(ch, ...args) : fake(ch, args as unknown[])
}

// --- Actions ---
async function guarded<T>(p: Promise<T>): Promise<T | undefined> {
  try {
    return await p
  } catch (e: any) {
    notice.value = String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    return undefined
  }
}

/** Remember which chat is open across reloads; an empty value means a new-chat draft. */
export function setActiveThread(id: string | null) {
  activeId.value = id
  try {
    localStorage.setItem('pengy.activeThreadId', id ?? '')
  } catch {}
}

export function setActiveWorkspace(id: string | null) {
  activeWorkspaceId.value = id
  try {
    if (id) localStorage.setItem('pengy.activeWorkspaceId', id)
    else localStorage.removeItem('pengy.activeWorkspaceId')
  } catch {}
}

export function toggleProjectCollapsed(id: string) {
  const next = { ...collapsedProjects.value, [id]: !collapsedProjects.value[id] }
  collapsedProjects.value = next
  try {
    localStorage.setItem('pengy.collapsedProjects', JSON.stringify(next))
  } catch {}
}

export const projectById = (id: string | null | undefined) => (id ? workspaceTree.value.projects.find((p) => p.id === id) : undefined)
export const activeThread = () => threads.value.find((t) => t.id === activeId.value)
export const activeProject = () => projectById(activeId.value ? activeThread()?.projectId : draftProjectId.value)

export function setDraftText(text: string) {
  draftText.value = text
  try {
    if (text) localStorage.setItem('pengy.draftText', text)
    else localStorage.removeItem('pengy.draftText')
  } catch {}
}

export async function setDraftProject(projectId: string | null) {
  draftProjectId.value = projectId
  try {
    if (projectId) localStorage.setItem('pengy.draftProjectId', projectId)
    else localStorage.removeItem('pengy.draftProjectId')
  } catch {}
  if (activeId.value === null) {
    activeProjectId.value = projectId
    const r = await guarded(invoke('projects:activate', projectId))
    if (r) settings.value = r
  }
}

function syncWorkspaceSelection(tree: WorkspaceTree) {
  workspaceTree.value = tree
  const valid = tree.workspaces.some((w) => w.id === activeWorkspaceId.value)
  if (!valid) setActiveWorkspace(tree.workspaces[0]?.id ?? null)
  if (draftProjectId.value && !tree.projects.some((p) => p.id === draftProjectId.value)) {
    void setDraftProject(null)
  }
}

export async function refreshWorkspaces() {
  syncWorkspaceSelection(await invoke('workspaces:list'))
}

export async function selectThread(id: string) {
  appPage.value = 'chat'
  setActiveThread(id)
  const t = threads.value.find((x) => x.id === id)
  const pid = t?.projectId ?? null
  activeProjectId.value = pid
  const wid = pid ? projectById(pid)?.workspaceId ?? t?.workspaceId ?? null : t?.workspaceId ?? null
  if (wid && wid !== activeWorkspaceId.value) setActiveWorkspace(wid)
  const r = await guarded(invoke('projects:activate', pid))
  if (r) settings.value = r
}

export async function initState() {
  settings.value = await invoke('settings:get')
  await refreshWorkspaces()
  await refreshThreads()
  let saved: string | null = null
  try {
    saved = localStorage.getItem('pengy.activeThreadId')
  } catch {}
  if (saved === '') {
    // The app closed on a new-chat draft: restore it, draft text and project already persisted.
    setActiveThread(null)
    await setDraftProject(draftProjectId.value)
    return
  }
  const remembered = saved ? threads.value.find((t) => t.id === saved) : null
  if (remembered) {
    await selectThread(remembered.id)
    return
  }
  if (!threads.value.length) await newThread(null)
  else await selectThread(threads.value[0].id)
}

export async function refreshThreads() {
  threads.value = await invoke('threads:list')
}

export async function newThread(projectId?: string | null) {
  appPage.value = 'chat'
  setActiveThread(null)
  const pid = projectId !== undefined ? projectId : draftProjectId.value
  await setDraftProject(pid)
  const p = projectById(pid)
  if (p && p.workspaceId !== activeWorkspaceId.value) setActiveWorkspace(p.workspaceId)
}

export async function materializeDraftThread(): Promise<ThreadRow> {
  const pid = draftProjectId.value
  const wid = pid ? projectById(pid)?.workspaceId ?? activeWorkspaceId.value : activeWorkspaceId.value
  const t = await invoke('threads:create', undefined, pid, wid)
  await refreshThreads()
  setActiveThread(t.id)
  activeProjectId.value = t.projectId
  setDraftText('')
  draftProjectId.value = null
  try {
    localStorage.removeItem('pengy.draftProjectId')
  } catch {}
  return t
}

export async function moveThread(id: string, projectId: string | null) {
  await guarded(invoke('threads:move', id, projectId))
  await refreshThreads()
  if (activeId.value === id) {
    activeProjectId.value = projectId
    const r = await guarded(invoke('projects:activate', projectId))
    if (r) settings.value = r
  }
}

/** Moving a chat to another workspace takes it out of its project. */
export async function moveThreadWorkspace(id: string, workspaceId: string | null) {
  await guarded(invoke('threads:moveWorkspace', id, workspaceId))
  await refreshThreads()
  if (activeId.value === id) {
    activeProjectId.value = null
    const r = await guarded(invoke('projects:activate', null))
    if (r) settings.value = r
  }
}

export async function createWorkspace(name: string) {
  const prev = new Set(workspaceTree.value.workspaces.map((w) => w.id))
  const tree = await guarded(invoke('workspaces:create', name))
  if (!tree) return
  syncWorkspaceSelection(tree)
  const created = tree.workspaces.find((w) => !prev.has(w.id)) ?? tree.workspaces[tree.workspaces.length - 1]
  if (created) setActiveWorkspace(created.id)
}

export async function renameWorkspace(id: string, name: string) {
  const tree = await guarded(invoke('workspaces:rename', id, name))
  if (tree) syncWorkspaceSelection(tree)
}

export async function deleteWorkspace(id: string) {
  const tree = await guarded(invoke('workspaces:delete', id))
  if (!tree) return
  syncWorkspaceSelection(tree)
  await refreshThreads()
  if (activeId.value) await selectThread(activeId.value)
}

export async function createProject(workspaceId: string, name: string, instructions = '', folderPath: string | null = null) {
  const prev = new Set(workspaceTree.value.projects.map((p) => p.id))
  const tree = await guarded(invoke('projects:create', workspaceId, name, instructions, folderPath))
  if (!tree) return undefined
  syncWorkspaceSelection(tree)
  return tree.projects.find((p) => !prev.has(p.id))
}

export async function updateProject(id: string, patch: ProjectPatch) {
  const tree = await guarded(invoke('projects:update', id, patch))
  if (!tree) return
  syncWorkspaceSelection(tree)
  if (activeProject()?.id === id) {
    const r = await guarded(invoke('projects:activate', id))
    if (r) settings.value = r
  }
}

export async function deleteProject(id: string) {
  const tree = await guarded(invoke('projects:delete', id))
  if (!tree) return
  syncWorkspaceSelection(tree)
  await refreshThreads()
  if (activeProjectId.value === id) {
    activeProjectId.value = null
    const r = await guarded(invoke('projects:activate', null))
    if (r) settings.value = r
  }
}

export const pickProjectFolder = () => guarded(invoke('projects:pickFolder'))

export async function removeThread(id: string) {
  await invoke('threads:delete', id)
  await refreshThreads()
  if (activeId.value === id) {
    if (!threads.value.length) await newThread(null)
    else await selectThread(threads.value[0].id)
  }
}

export const saveKey = async (p: ProviderId, key: string) => {
  const r = await guarded(invoke('settings:setKey', p, key))
  if (r) settings.value = r
  else settings.value = await invoke('settings:get') // the key may have been saved even though the model list failed
  return !!r
}
export async function connectOllama(url: string) {
  const r = await guarded(invoke('settings:connectOllama', url))
  if (r) settings.value = r
  return !!r
}
export const clearKey = async (p: ProviderId) => void (settings.value = (await guarded(invoke('settings:clearKey', p))) ?? settings.value)
export const addCustomProvider = async (name: string, baseUrl: string, key: string) => {
  const r = await guarded(invoke('providers:addCustom', name, baseUrl, key))
  if (r) settings.value = r
  else settings.value = await invoke('settings:get') // the provider may have been saved even though the model list failed
  return !!r
}
export const removeCustomProvider = async (id: string) => void (settings.value = (await guarded(invoke('providers:removeCustom', id))) ?? settings.value)
export const updateSettings = async (patch: Parameters<IpcInvoke['settings:update']>[0]) => void (settings.value = (await guarded(invoke('settings:update', patch))) ?? settings.value)
export const setVariant = async (model: string, variant: string) => void (settings.value = (await guarded(invoke('settings:setVariant', model, variant))) ?? settings.value)
export const selectModelVariant = async (model: string, variant: string) => void (settings.value = (await guarded(invoke('settings:selectModelVariant', model, variant))) ?? settings.value)
export const pickWorkspace = async () => void (settings.value = (await guarded(invoke('workspace:pick'))) ?? settings.value)
export const setWorkspace = async (path: string) => void (settings.value = (await guarded(invoke('workspace:set', path))) ?? settings.value)


export const modelKey = (m: ModelEntry) => `${m.provider}:${m.id}`
export const providerLabel = (id: string) => settings.value?.customProviders.find((c) => c.id === id)?.name ?? PROVIDERS.find((p) => p.id === id)?.label ?? id
export const baseName = (p: string | null) => (p ? p.split('/').filter(Boolean).pop() ?? p : null)
export function ago(t: number) {
  const m = Math.floor((Date.now() - t) / 60000)
  if (m < 1) return 'now'
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h}h` : h < 48 ? 'Yesterday' : new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}
