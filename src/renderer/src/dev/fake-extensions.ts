// Connectors, plugins, skills, memory and instructions. Part of the stand-in backend, see fakeBackend.
import { type McpServerInfo, type PluginsState, type SkillInfo, type Profile } from '../../../shared/ipc';
import { settings } from './fake-settings';
import type { Answers } from './fake-answers';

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
  catalog: fakePlugins.catalog.map((entry) => ({
    ...entry,
    installed: fakePlugins.installed.some((i) => i.key === entry.key),
    unsupported: entry.name === 'deploy-helper' ? 'Hosted outside GitHub, which Mempengy cannot fetch yet.' : undefined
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
    id: 'builtin:create-skill',
    dir: 'create-skill',
    name: 'create-skill',
    description: 'Use when the user asks to create, change or improve a skill.',
    source: 'builtin',
    enabled: true
  },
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

/** What each channel answers. The types come from the contract, so an answer the app could not get does not compile. */
const unsupportedParts = (plugin: string): string[] => {
  if (plugin === 'agent-sdk-dev') {
    return ['1 command', '2 agents'];
  }

  return plugin === 'pr-review' ? ['hooks'] : [];
};

export const extensionAnswers: Answers = {
  'mcp:list': async () => [...fakeMcp],
  'mcp:configured': async () => [...fakeMcp],
  'mcp:reload': async () => [...fakeMcp],
  'mcp:add': async (...args) => {
    const [server, i] = args;
    if (server === 'broken') {
      throw new Error('Could not start the server.');
    }

    const authType = i.auth?.type ?? 'none';
    const isUrl = /^https?:/.test(i.target);
    fakeMcp = [
      ...fakeMcp,
      {
        name: server,
        kind: isUrl ? 'url' : 'command',
        target: i.target,
        secretNames: i.secrets.map((secret) => secret.name),
        auth: authType === 'bearer' ? 'header' : authType,
        signedIn: authType === 'oauth' ? false : undefined,
        needsSignIn: authType === 'oauth' ? true : undefined,
        ok: authType !== 'oauth',
        tools: authType === 'oauth' ? [] : [`${server}_search`, `${server}_read`]
      }
    ];

    return [...fakeMcp];
  },
  'mcp:signin': async (...args) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    fakeMcp = fakeMcp.map((server) =>
      server.name === args[0]
        ? { ...server, ok: true, needsSignIn: undefined, signedIn: true, tools: [`${server.name}_search`, `${server.name}_read`] }
        : server
    );

    return [...fakeMcp];
  },
  'mcp:cancelsignin': () => undefined,
  'mcp:signout': async (...args) => {
    fakeMcp = fakeMcp.map((server) => (server.name === args[0] ? { ...server, ok: false, signedIn: false, needsSignIn: true, tools: [] } : server));

    return [...fakeMcp];
  },
  'plugins:state': async () => fakeSnap(),
  'plugins:addMarketplace': async (...args) => {
    await new Promise((resolve) => setTimeout(resolve, 900));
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
    await new Promise((resolve) => setTimeout(resolve, 700));
    fakePlugins.marketplaces = fakePlugins.marketplaces.map((marketplace) => ({ ...marketplace, updatedAt: Date.now() }));

    return fakeSnap();
  },
  'plugins:removeMarketplace': async () => {
    fakePlugins = { ...fakePlugins, marketplaces: [], catalog: [] };

    return fakeSnap();
  },
  'plugins:staged': (key) => ({
    key,
    name: String(key).split('@')[0],
    description: 'Query and describe a Postgres database.',
    skills: [{ name: 'postgres-guide', description: 'How to work with Postgres the way this team does it.' }],
    connectors: [{ name: 'postgres', kind: 'command', target: 'npx -y @modelcontextprotocol/server-postgres' }],
    unsupported: [],
    warnings: [],
    fingerprint: 'demo'
  }),
  'skills:stagedGithub': () => null,
  'plugins:inspect': async (...args) => {
    await new Promise((resolve) => setTimeout(resolve, 800));
    const plugin = String(args[0]).split('@')[0];
    const mcpy = plugin === 'postgres' || plugin === 'sentry' || plugin === 'notion-notes';

    return {
      key: args[0],
      name: plugin,
      description: FAKE_PLUGINS.find((entry) => entry.name === plugin)?.description ?? '',
      version: '1.2.0',
      author: 'Acme',
      homepage: 'https://example.com',
      skills:
        plugin === 'agent-sdk-dev'
          ? []
          : [
              { name: `${plugin}-guide`, description: `How to work with ${plugin} the way this team does it.` },
              { name: `${plugin}-checklist`, description: 'A short checklist to run before you finish.' }
            ],
      connectors: mcpy
        ? [
            {
              name: plugin,
              kind: plugin === 'sentry' ? 'url' : 'command',
              target: plugin === 'sentry' ? 'https://mcp.sentry.dev/mcp' : `npx -y @modelcontextprotocol/server-${plugin}`
            }
          ]
        : [],
      unsupported: unsupportedParts(plugin),
      warnings: plugin === 'agent-sdk-dev' ? ['Nothing in this plugin works in Mempengy yet.'] : [],
      fingerprint: `fp-${plugin}`
    };
  },
  'plugins:install': async (...args) => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    const entry = fakePlugins.catalog.find((item) => item.key === args[0]);
    if (!entry) {
      throw new Error('No such plugin.');
    }

    fakePlugins.installed = [
      ...fakePlugins.installed.filter((i) => i.key !== args[0]),
      {
        key: entry.key,
        name: entry.name,
        marketplace: 'official',
        version: entry.version,
        enabled: true,
        description: entry.description,
        author: entry.author,
        installedAt: Date.now(),
        skills: 2,
        connectors: entry.name === 'sentry' || entry.name === 'postgres' || entry.name === 'notion-notes' ? 1 : 0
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
    fakeSkills = fakeSkills.map((skill) => (skill.id === args[0] ? { ...skill, enabled: args[1] } : skill));

    return [...fakeSkills];
  },
  'skills:read': async (...args) =>
    `---\nname: ${String(args[0]).split(':')[1]}\ndescription: Example\n---\n\n# Steps\n\n1. Gather the facts.\n2. Draft.\n3. Review.\n`,
  'skills:import': async () => [...fakeSkills],
  'skills:create': async (...args) => {
    const [name, description, , body] = args;
    fakeSkills = [...fakeSkills, { id: `${body}:${name}`, dir: name, name, description, source: body, enabled: true }];

    return [...fakeSkills];
  },
  'skills:remove': async (...args) => {
    fakeSkills = fakeSkills.filter((skill) => skill.id !== args[0]);

    return [...fakeSkills];
  },
  'skills:reveal': () => undefined,
  'memory:list': async () => fakeMemory,
  'memory:remove': async (...args) => {
    fakeMemory = fakeMemory.filter((note) => note.id !== args[0]);

    return fakeMemory;
  },
  'memory:clear': async () => {
    fakeMemory = [];

    return fakeMemory;
  },
  'profile:set': async (...args) => {
    const patch = args[0] as Partial<Profile>;
    settings.profile = { ...settings.profile, ...patch, personaName: (patch.personaName ?? settings.profile.personaName).trim() || 'Pengy' };

    return { ...settings };
  },
  'instructions:setGlobal': async (...args) => {
    settings.instructions = args[0];

    return { ...settings };
  },
  'instructions:draft': async () => '- Run the tests before you say a change is done.',
  'instructions:project': async () => ({ ...fakeProjectMd }),
  'instructions:saveProject': async (...args) => {
    fakeProjectMd = { ...fakeProjectMd, exists: true, content: args[0] };

    return { ...fakeProjectMd };
  },
  'mcp:remove': async (...args) => {
    fakeMcp = fakeMcp.filter((server) => server.name !== args[0]);

    return [...fakeMcp];
  }
};
