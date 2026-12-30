import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { McpServerConfig } from '../agent/mcp/mcp';
import { readSkillMeta } from './contents';
import { inside } from './files';
import type { InstalledRecord, PluginSkill } from './records';

/** What installed plugins give the agent. */

/** The connectors of the given plugins under names that do not collide, each with the plugin that owns it. */
export function namedConnectors(
  records: InstalledRecord[],
  connectorsOf: (record: InstalledRecord) => Record<string, McpServerConfig>
): Record<string, McpServerConfig & { plugin: string; revision?: number }> {
  const out: Record<string, McpServerConfig & { plugin: string; revision?: number }> = {};
  for (const record of records) {
    for (const [server, cfg] of Object.entries(connectorsOf(record))) {
      const serverName = freeName(out, server === record.name ? record.name : `${record.name}-${server}`);
      out[serverName] = { ...cfg, plugin: record.displayName ?? record.name, ...(record.revision ? { revision: record.revision } : {}) };
    }
  }

  return out;
}

function freeName(taken: Record<string, unknown>, wanted: string): string {
  let name = wanted.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 32);
  for (let i = 2; taken[name]; i++) {
    name = `${name.slice(0, 29)}-${i}`;
  }

  return name;
}

export function installedSkills(installedDir: string, record: InstalledRecord): PluginSkill[] {
  const base = join(installedDir, record.folder);

  return record.skills.flatMap((rel) => {
    const abs = join(base, rel);
    const file = join(abs, 'SKILL.md');
    const meta = inside(base, abs) && existsSync(file) ? readSkillMeta(file) : null;
    if (!meta) {
      return [];
    }

    return [
      { folder: record.folder, plugin: record.displayName ?? record.name, dir: basename(rel), rel, file, name: meta.name, description: meta.description }
    ];
  });
}
