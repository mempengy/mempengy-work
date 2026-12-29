import type { McpServerInfo, McpServerInput } from './connectors';
import type { GithubSkillPreview, PluginPreview, PluginsState, SkillInfo } from './plugins';

/** What extends the agent: MCP servers, plugins and skills. */
export interface ExtensionIpc {
  'mcp:pending': (threadId: string) => string[];
  'mcp:list': () => McpServerInfo[];
  'mcp:configured': () => McpServerInfo[];
  'mcp:add': (name: string, input: McpServerInput) => McpServerInfo[];
  'mcp:remove': (name: string) => McpServerInfo[];
  'mcp:reload': () => McpServerInfo[];
  'mcp:signin': (name: string) => McpServerInfo[];
  'mcp:cancelsignin': (name: string) => void;
  'mcp:signout': (name: string) => McpServerInfo[];
  'plugins:state': () => PluginsState;
  'plugins:addMarketplace': (input: string) => PluginsState;
  'plugins:refreshMarketplace': (name: string) => PluginsState;
  'plugins:removeMarketplace': (name: string) => PluginsState;
  'plugins:inspect': (key: string) => PluginPreview;
  'plugins:install': (key: string, fingerprint: string) => PluginsState;
  'plugins:discard': (key: string) => void;
  'plugins:staged': (key: string) => PluginPreview | null;
  'plugins:toggle': (key: string, enabled: boolean) => PluginsState;
  'plugins:uninstall': (key: string) => PluginsState;
  /** The skills a chat can use, its folder's own included; without a chat, the open project's. */
  'skills:list': (threadId?: string) => SkillInfo[];
  'skills:toggle': (id: string, enabled: boolean) => SkillInfo[];
  'skills:read': (id: string) => string;
  'skills:import': () => SkillInfo[] | null;
  'skills:previewGithub': (repo: string, ref?: string, path?: string) => GithubSkillPreview;
  'skills:installGithub': (key: string, fingerprint: string) => SkillInfo[];
  'skills:discardGithub': (key: string) => void;
  'skills:stagedGithub': (key: string) => { preview: GithubSkillPreview; text: string } | null;
  'skills:create': (name: string, description: string, body: string, where: 'user' | 'project') => SkillInfo[];
  'skills:remove': (id: string) => SkillInfo[];
  /** Replaces the SKILL.md of one of the user's own skills. */
  'skills:save': (id: string, text: string) => SkillInfo[];
  /** Adds a skill from a zip of its folder or from a SKILL.md. */
  'skills:importFile': (fileName: string, bytes: Uint8Array) => SkillInfo[];
  'skills:reveal': () => void;
}
