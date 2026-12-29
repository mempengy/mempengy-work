import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { PluginPreview } from '@mempengy/shared/ipc';
import type { McpServerConfig } from '../agent/mcp';
import { copy } from '@mempengy/themes/active';
import { authorOf, homepageOf, type CatalogEntry } from './catalog';
import type { pluginContents } from './contents';
import { inside, measure, removeLinks } from './files';
import type { Net } from './net';
import type { MarketplaceRecord } from './records';
import { resolveSource } from './sources';

/** Getting a plugin's files into a temporary folder of their own, and describing them, without installing or running anything. */

const run = promisify(execFile);

export const MAX_PLUGIN = 60 * 1024 * 1024;
export const MAX_FILES = 8000;

export async function fetchTree(net: Net, repo: string, ref: string | undefined, max: number): Promise<{ root: string; cleanup: () => void }> {
  const downloadDir = mkdtempSync(join(tmpdir(), 'pengy-dl-'));
  const cleanup = () => rmSync(downloadDir, { recursive: true, force: true });
  try {
    const tgz = join(downloadDir, 'src.tgz');
    await net.download(`https://codeload.github.com/${repo}/tar.gz/${ref ?? 'HEAD'}`, tgz, max);
    const out = join(downloadDir, 'x');
    mkdirSync(out);
    await run('tar', ['-xzf', tgz, '-C', out], { timeout: 120_000 });
    removeLinks(out);
    const kids = readdirSync(out);

    return { root: kids.length === 1 && lstatSync(join(out, kids[0])).isDirectory() ? join(out, kids[0]) : out, cleanup };
  } catch (e) {
    cleanup();
    throw e;
  }
}

type Source = Exclude<ReturnType<typeof resolveSource>, { kind: 'unsupported' }>;

/** The plugin's folder: inside the marketplace's repository, or fetched from its own. `drop` removes what was fetched for it. */
async function sourceFolder(net: Net, src: Source, marketplace: MarketplaceRecord, repo: string): Promise<{ from: string; drop: () => void }> {
  if (src.kind === 'relative') {
    if (marketplace.source.type !== 'github') {
      throw new Error(copy.system.plugins.needsGithub);
    }

    const from = resolve(repo, src.path);
    if (!inside(repo, from)) {
      throw new Error(copy.system.plugins.pathLeavesMarketplace);
    }

    return { from, drop: () => {} };
  }

  const tree = await fetchTree(net, src.repo, src.sha ?? src.ref, MAX_PLUGIN);
  const from = src.subdir ? resolve(tree.root, src.subdir) : tree.root;
  if (!inside(tree.root, from)) {
    throw new Error(copy.system.plugins.pathLeavesRepo);
  }

  return { from, drop: tree.cleanup };
}

/** `repo` is where the marketplace's own repository was kept. */
export async function stagePlugin(net: Net, marketplace: MarketplaceRecord | undefined, entry: CatalogEntry | undefined, repo: string) {
  if (!marketplace || !entry) {
    throw new Error(copy.system.plugins.notListed);
  }

  const src = resolveSource(entry.source);
  if (src.kind === 'unsupported') {
    throw new Error(src.reason);
  }

  const holder = mkdtempSync(join(tmpdir(), 'pengy-plugin-'));
  const dir = join(holder, 'plugin');
  const cleanup = () => rmSync(holder, { recursive: true, force: true });
  try {
    const { from, drop } = await sourceFolder(net, src, marketplace, repo);
    if (!existsSync(from) || !statSync(from).isDirectory()) {
      throw new Error(copy.system.plugins.folderMissing);
    }

    const sz = measure(from);
    if (sz.bytes > MAX_PLUGIN || sz.files > MAX_FILES) {
      throw new Error(copy.system.plugins.tooLarge);
    }

    cpSync(from, dir, { recursive: true, dereference: false });
    drop();

    return { dir, entry, sha: src.kind === 'github' ? src.sha : undefined, cleanup };
  } catch (e) {
    cleanup();
    throw e;
  }
}

type Contents = ReturnType<typeof pluginContents>;

/** Of all its files and of what the marketplace says of it, so that what is installed is what was looked at, on whichever server. */
const fingerprint = (entry: CatalogEntry, files: string) => createHash('sha256').update(JSON.stringify({ entry, files })).digest('hex').slice(0, 32);

function warningsFor(contents: Contents): string[] {
  const warnings: string[] = [];
  if (contents.missing.length) {
    warnings.push(copy.system.plugins.needsEnv(contents.missing.map((variable) => `$${variable}`).join(', ')));
  }

  if (!contents.skills.length && !Object.keys(contents.connectors).length) {
    warnings.push(copy.system.plugins.nothingWorks);
  }

  return warnings;
}

const connectorPreview = ([name, cfg]: [string, McpServerConfig]) => ({
  name,
  kind: 'url' in cfg ? ('url' as const) : ('command' as const),
  target: 'url' in cfg ? cfg.url : [cfg.command, ...(cfg.args ?? [])].join(' ')
});

/** What the person is shown before installing. `files` is the fingerprint of the plugin's folder. */
export function previewOf(
  key: string,
  { entry, contents, files, installedVersion }: { entry: CatalogEntry; contents: Contents; files: string; installedVersion: string | undefined }
): PluginPreview {
  const { manifest } = contents;
  const version = String(entry.version ?? manifest.version ?? '');

  return {
    key,
    name: entry.name,
    displayName: typeof entry.displayName === 'string' ? entry.displayName : undefined,
    description: String(entry.description ?? manifest.description ?? ''),
    version: version || undefined,
    author: authorOf(entry.author) ?? authorOf(manifest.author),
    homepage: homepageOf(entry.homepage),
    installedVersion,
    skills: contents.skills.map((skill) => ({ name: skill.name, description: skill.description })),
    connectors: Object.entries(contents.connectors).map(connectorPreview),
    unsupported: contents.unsupported,
    warnings: warningsFor(contents),
    fingerprint: fingerprint(entry, files)
  };
}
