import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parseSkillMetadata } from 'deepagents';
import { parseMcpConfig } from '../agent/mcp/mcp';
import { copy } from '@mempengy/themes/active';
import { asList, serversIn, type CatalogEntry } from './catalog';
import { expand, inside, readOptionalJson } from './files';

type PluginManifest = Record<string, unknown>;

/** A skill's header, or null when it cannot be read. */
export function readSkillMeta(file: string) {
  try {
    return parseSkillMetadata(file, 'user');
  } catch {
    return null;
  }
}

/** The folders the entry or the manifest names for skills, or one level under each when it is not a skill itself. */
function skillFolders(dir: string, entry: CatalogEntry | undefined, manifest: PluginManifest): string[] {
  const declared = [entry?.skills, manifest.skills].flatMap(asList).filter((value): value is string => typeof value === 'string');
  const roots = declared.length ? declared : ['./skills'];

  return roots.flatMap((root) => {
    const abs = resolve(dir, root);
    if (!inside(dir, abs) || !existsSync(abs) || !statSync(abs).isDirectory()) {
      return [];
    }

    return existsSync(join(abs, 'SKILL.md')) ? [abs] : subfolders(abs);
  });
}

const subfolders = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => join(dir, e.name));

function skillsIn(dir: string, folders: string[]) {
  const skills: { rel: string; name: string; description: string }[] = [];
  const seen = new Set<string>();
  for (const abs of folders) {
    const md = join(abs, 'SKILL.md');
    const rel = relative(dir, abs);
    if (seen.has(rel) || !/^[A-Za-z0-9._/-]+$/.test(rel) || !existsSync(md)) {
      continue;
    }

    const meta = readSkillMeta(md);
    if (meta) {
      seen.add(rel);
      skills.push({ rel, name: meta.name, description: meta.description });
    }
  }

  return skills;
}

/** Connectors: .mcp.json, the manifest, or the marketplace entry. `readJsonAt` reads a file of the plugin by its path in it. */
export function declaredConnectors(
  readJsonAt: (path: string) => Record<string, unknown> | undefined,
  entry: CatalogEntry | undefined,
  manifest: PluginManifest
): Record<string, unknown> {
  const raw: Record<string, unknown> = {};
  const take = (source: unknown) => {
    const servers = serversIn(source);
    for (const [name, connector] of Object.entries(servers)) {
      if (connector && typeof connector === 'object' && ('command' in connector || 'url' in connector)) {
        raw[name] = connector;
      }
    }
  };

  take(readJsonAt('.mcp.json'));
  for (const source of [manifest.mcpServers, entry?.mcpServers]) {
    take(typeof source === 'string' ? readJsonAt(source) : source);
  }

  return raw;
}

/** Parts of Claude plugins Mempengy does not use yet, so nothing is silently dropped. */
function unsupportedParts(dir: string, entry: CatalogEntry | undefined, manifest: PluginManifest): string[] {
  const count = (sub: string) => (existsSync(join(dir, sub)) ? readdirSync(join(dir, sub)).filter((file) => !file.startsWith('.')).length : 0);
  const unsupported: string[] = [];
  if (count('commands')) {
    unsupported.push(copy.system.plugins.commands(count('commands')));
  }

  if (count('agents')) {
    unsupported.push(copy.system.plugins.agents(count('agents')));
  }

  if (existsSync(join(dir, 'hooks')) || manifest.hooks || entry?.hooks) {
    unsupported.push('hooks');
  }

  if (entry?.lspServers || manifest.lspServers) {
    unsupported.push(copy.system.plugins.languageServers);
  }

  return unsupported;
}

/** A JSON file of the plugin's, or nothing for a path that leads out of it. */
function readWithin(dir: string, path: string) {
  const file = resolve(dir, path);

  return inside(dir, file) ? readOptionalJson(file) : undefined;
}

/** The skills and connectors inside a plugin folder, as the plugin and its marketplace entry describe them. */
export function pluginContents(dir: string, entry: CatalogEntry | undefined, installRoot: string) {
  const manifest = readOptionalJson(join(dir, '.claude-plugin', 'plugin.json')) ?? {};
  const skills = skillsIn(dir, skillFolders(dir, entry, manifest));
  const raw = declaredConnectors((path) => readWithin(dir, path), entry, manifest);
  const missing = new Set<string>();
  const text = expand(JSON.stringify({ mcpServers: raw }), installRoot.replace(/\\/g, '\\\\'), missing);
  const connectors = parseMcpConfig(text);

  return { skills, connectors, missing: [...missing], unsupported: unsupportedParts(dir, entry, manifest), manifest };
}
