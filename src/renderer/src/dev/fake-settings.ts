// Settings, providers, usage and data. Part of the stand-in backend, see fakeBackend.
import { type ProviderId, type ProviderMeta, type ProviderUsage, type PublicSettings } from '../../../shared/ipc';
import { findModel, formatModelRef } from '../../../shared/model-ref';
import type { Answers } from './fake-answers';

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
export const fakeSettings: PublicSettings = {
  providers: FAKE_PROVIDERS,
  keys: Object.fromEntries(FAKE_PROVIDERS.map((provider) => [provider.id, false])) as Record<string, boolean>,
  authStatus: Object.fromEntries(FAKE_PROVIDERS.map((provider) => [provider.id, { connected: false }])),
  ollamaUrl: 'http://127.0.0.1:11434',
  customProviders: [],
  models: [],
  orchestrator: { isOn: false, design: '', build: '', explore: '' },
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
  computerAccess: 'ask',
  huddleBudget: 0,
  maxParallelAgents: 2,
  huddleHatch: true,
  huddleHatchLimit: 12,
  huddleThreadLimit: 4,
  huddleDepthLimit: 6,
  huddleEnabled: true,
  search: { provider: 'duckduckgo', searxngUrl: '', keys: { duckduckgo: false, brave: false, tavily: false, exa: false, searxng: false } },
  instructions: '',
  profile: { personaName: 'Pengy', tone: '', userName: '' },
  // Add ?onboarding to the preview URL to see the first-launch dialog.
  onboarded: typeof location === 'undefined' || !location.search.includes('onboarding'),
  encryptionAvailable: true
};

const FAKE_MODELS: Partial<Record<ProviderId, string[]>> = {
  anthropic: ['claude-opus-5-5', 'claude-sonnet-5-5'],
  'opencode-go': ['glm-5.3', 'deepseek-v4-pro'],
  opencode: ['big-pickle']
};

/** Display names, as providers report them. A model missing here is shown by its id. */
const FAKE_NAMES: Record<string, string> = {
  'claude-opus-5-5': 'Claude Opus 5.5',
  'claude-sonnet-5-5': 'Claude Sonnet 5.5',
  'glm-5.3': 'GLM-5.3',
  'deepseek-v4-pro': 'DeepSeek V4 Pro',
  'big-pickle': 'Big Pickle'
};

const FAKE_VARIANTS: Record<string, string[]> = { 'glm-5.3': ['low', 'high', 'max'], 'claude-opus-5-5': ['low', 'medium', 'high'] };

export const settings = fakeSettings;

export const settingsAnswers: Answers = {
  'settings:get': async () => ({ ...settings }),
  'settings:setKey': async (...args) => {
    const provider = args[0];
    settings.keys[provider] = true;
    settings.models = [
      ...settings.models.filter((model) => model.provider !== provider),
      ...(FAKE_MODELS[provider] ?? ['demo-model']).map((id) => ({
        provider,
        id,
        ...(FAKE_NAMES[id] ? { name: FAKE_NAMES[id] } : {}),
        ...(FAKE_VARIANTS[id] ? { variants: FAKE_VARIANTS[id] } : {})
      }))
    ];
    if (!settings.activeModel) {
      settings.activeModel = formatModelRef(settings.models[0]);
    }

    return { settings: { ...settings } };
  },
  'settings:connectOllama': async (...args) => {
    settings.ollamaUrl = args[0];
    settings.models = [...settings.models.filter((model) => model.provider !== 'ollama'), { provider: 'ollama', id: 'llama3.2' }];

    return { ...settings };
  },
  'settings:clearKey': async (...args) => {
    settings.keys[args[0]] = false;
    settings.models = settings.models.filter((model) => model.provider !== args[0]);
    if (!findModel(settings.models, settings.activeModel)) {
      settings.activeModel = settings.models[0] ? formatModelRef(settings.models[0]) : '';
    }

    return { ...settings };
  },
  'providers:addCustom': async (...args) => {
    const [name, baseUrl, key] = args;
    const cid = `custom-${crypto.randomUUID().slice(0, 12)}`;
    settings.customProviders = [...settings.customProviders, { id: cid, name, baseUrl }];
    settings.keys[cid] = !!key;
    settings.models = [...settings.models.filter((model) => model.provider !== cid), { provider: cid, id: 'custom-model', variants: ['low', 'high'] }];
    if (!settings.activeModel) {
      settings.activeModel = formatModelRef(settings.models[0]);
    }

    return { settings: { ...settings } };
  },
  'providers:removeCustom': async (...args) => {
    const id = args[0];
    settings.customProviders = settings.customProviders.filter((provider) => provider.id !== id);
    settings.keys[id] = false;
    settings.models = settings.models.filter((model) => model.provider !== id);
    if (!findModel(settings.models, settings.activeModel)) {
      settings.activeModel = settings.models[0] ? formatModelRef(settings.models[0]) : '';
    }

    return { ...settings };
  },
  'settings:setSearchKey': async (provider) => {
    settings.search = { ...settings.search, keys: { ...settings.search.keys, [provider]: true } };

    return { ...settings };
  },
  'settings:clearSearchKey': async (provider) => {
    settings.search = { ...settings.search, keys: { ...settings.search.keys, [provider]: false } };

    return { ...settings };
  },
  'settings:setSearch': async (patch) => {
    settings.search = { ...settings.search, ...patch };

    return { ...settings };
  },
  'data:usage': async () => ({ history: 38e6, workspaces: 1.2e9, chats: 214 }),
  'data:clear': () => undefined,
  'data:reset': () => undefined,
  'data:status': async () => null,
  'data:cancel': () => undefined,
  'data:export': async () => {
    const emit = (doc: object) => window.dispatchEvent(new CustomEvent('fake:data-progress', { detail: doc }));
    const total = 1.24e9;
    emit({ op: 'export', stage: 'running', phase: 'Chats', done: 0, total: 214, bytes: 0, totalBytes: total });
    for (let i = 1; i <= 4; i++) {
      await new Promise((resolve) => setTimeout(resolve, 700));
      emit({ op: 'export', stage: 'running', phase: i < 3 ? 'Chats' : 'Workspace files', done: i * 50, total: 214, bytes: (total * i) / 5, totalBytes: total });
    }

    emit({ op: 'export', stage: 'finishing', bytes: total, totalBytes: total });
    await new Promise((resolve) => setTimeout(resolve, 1200));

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
  'usage:chat': async () => [
    { provider: 'anthropic', model: 'claude-opus-5-5', input: 41_000, cached: 182_000, output: 6_400, calls: 12, unreported: 0 },
    { provider: 'anthropic', model: 'claude-sonnet-5-5', input: 63_000, cached: 240_000, output: 14_800, calls: 21, unreported: 0 }
  ],
  'usage:daily': async (...args) => {
    const now = new Date();
    const two = (value: number) => String(value).padStart(2, '0');
    const days = Array.from({ length: args[0] }, (_, i) => {
      const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - args[0] + 1 + i);
      const count = i % 7 === 3 ? 0 : 1 + ((i * 37) % 11);

      return {
        day: `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`,
        input: count * 42_000,
        cached: count * 91_000,
        output: count * 6_500,
        calls: count * 4,
        unreported: 0
      };
    });
    const all = days.reduce(
      (totals, day) => ({
        input: totals.input + day.input,
        cached: totals.cached + day.cached,
        output: totals.output + day.output,
        calls: totals.calls + day.calls
      }),
      {
        input: 0,
        cached: 0,
        output: 0,
        calls: 0
      }
    );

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
      return settings.keys[target] && sample[target] ? { [target]: sample[target] } : {};
    }

    return Object.fromEntries(Object.entries(sample).filter(([provider]) => settings.keys[provider]));
  },
  'app:takeOpenRequest': async () => null,
  'cli:status': async () => ({ state: 'missing', path: '/usr/local/bin/mempengy' }),
  'cli:install': async () => ({ state: 'installed', path: '/usr/local/bin/mempengy' }),
  'cli:uninstall': async () => ({ state: 'missing', path: '/usr/local/bin/mempengy' }),
  'computer:status': async () => ({ supported: true, accessibility: true, screen: false }),
  'computer:session': async () => null,
  'computer:showApp': async () => undefined,
  'computer:openPermission': async () => ({ supported: true, accessibility: true, screen: true }),
  'settings:update': async (...args) => {
    const { helperModels, orchestrator, ...rest } = args[0] as {
      helperModels?: Partial<typeof settings.helperModels>;
      orchestrator?: Partial<typeof settings.orchestrator>;
    } & Record<string, unknown>;
    Object.assign(settings, rest);
    if (rest.activeModel) {
      settings.orchestrator = { ...settings.orchestrator, isOn: false };
    }

    if (orchestrator) {
      const next = { ...settings.orchestrator, ...orchestrator };
      settings.orchestrator = { ...next, design: next.design || settings.activeModel };
    }

    if (helperModels) {
      settings.helperModels = { ...settings.helperModels, ...helperModels };
    }

    return { ...settings };
  },
  'workspace:pick': async () => {
    settings.workspace = '/Users/demo/new-project';
    settings.recents = [settings.workspace, ...settings.recents.filter((recent) => recent !== settings.workspace)];

    return { ...settings };
  },
  'workspace:set': async (...args) => {
    settings.workspace = args[0];

    return { ...settings };
  },
  'settings:setContextLimit': async () => fakeSettings,
  'settings:setVariant': async (...args) => {
    const [model, variant] = args;
    settings.activeVariants = { ...(settings.activeVariants ?? {}) };
    if (variant) {
      settings.activeVariants[model] = variant;
    } else {
      delete settings.activeVariants[model];
    }

    return { ...settings };
  },
  'settings:selectModelVariant': async (...args) => {
    const [model, variant] = args;
    settings.activeModel = model;
    settings.orchestrator = { ...settings.orchestrator, isOn: false };
    settings.activeVariants = { ...(settings.activeVariants ?? {}) };
    if (variant) {
      settings.activeVariants[model] = variant;
    } else {
      delete settings.activeVariants[model];
    }

    return { ...settings };
  },
  'settings:finishOnboarding': async () => {
    settings.onboarded = true;

    return { ...settings };
  },
  'settings:restartOnboarding': async () => {
    settings.onboarded = false;

    return { ...settings };
  }
};
