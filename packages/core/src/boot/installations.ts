import { fileDigest as digestOf } from '../workspace/remote/turn-files';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AppDb } from '../domains';
import { currentOwnerId, runAsOwner, runUnscoped } from '../ownership';
import { ownerDirectory } from '../owned-stores';
import type { AppPaths } from '../paths';
import type { BlobStore } from '../storage';
import type { ExtensionFile } from '../workspace/remote/turns';

interface FileRecord {
  path: string;
  key: string;
  digest: string;
  mode: number;
}

function collect(root: string, path: string): string[] {
  const folder = join(root, path);
  if (!existsSync(folder)) {
    return [];
  }

  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const child = `${path}/${entry.name}`;
    if (entry.isDirectory()) {
      return collect(root, child);
    }

    if (!entry.isFile()) {
      throw new Error('Only regular extension files can be installed.');
    }

    return [child];
  });
}

function checkedPath(root: string, path: string) {
  if (path.split('/').some((part) => !part || part === '..' || part === '.') || path.includes('\\')) {
    throw new Error('Invalid installation path.');
  }

  return join(root, path);
}

/** The server's file-based managers use a local cache of the owner's last committed installation. */
export class Installations {
  private readonly writes = new Map<string, Promise<void>>();

  constructor(
    private readonly db: AppDb,
    private readonly blobs: BlobStore,
    private readonly paths: AppPaths
  ) {}

  async restore() {
    const records = await runUnscoped(() => this.db.selectFrom('compute_installations').selectAll().execute());
    for (const record of records) {
      await runAsOwner(record.owner_id, async () => {
        const root = ownerDirectory(this.paths.user);
        const config = ownerDirectory(this.paths.config);
        mkdirSync(config, { recursive: true });
        writeFileSync(join(config, 'settings.json'), record.settings);
        for (const file of JSON.parse(record.manifest) as FileRecord[]) {
          const path = checkedPath(root, file.path);
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, await this.read(file), { mode: file.mode });
        }
      });
    }
  }

  private async read(record: FileRecord) {
    const bytes = await this.blobs.get(record.key);
    if (!bytes || digestOf(bytes) !== record.digest) {
      throw new Error('An installed extension file is missing or damaged.');
    }

    return bytes;
  }

  async spill(manifest: string | null | undefined): Promise<ExtensionFile[]> {
    const files = JSON.parse(manifest ?? '[]') as FileRecord[];

    return Promise.all(files.map(async (file) => ({ ...file, bytes: await this.read(file) })));
  }

  async saveSpill(files: ExtensionFile[], previous: string | null | undefined) {
    const old = new Map((JSON.parse(previous ?? '[]') as FileRecord[]).map((file) => [file.path, file]));
    const manifest: FileRecord[] = [];
    for (const { path, bytes, mode, digest } of files) {
      if (digestOf(bytes) !== digest) {
        throw new Error('Damaged spill file.');
      }

      const existing = old.get(path);
      const key =
        existing?.digest === digest ? existing.key : await this.blobs.put(bytes, { ownerId: currentOwnerId(), contentType: 'application/octet-stream' });
      manifest.push({ path, key, mode, digest });
    }

    return JSON.stringify(manifest);
  }

  async files(): Promise<ExtensionFile[]> {
    await this.writes.get(currentOwnerId());
    const row = await this.db.selectFrom('compute_installations').select('manifest').where('owner_id', '=', currentOwnerId()).executeTakeFirst();
    const manifest = JSON.parse(row?.manifest ?? '[]') as FileRecord[];

    return Promise.all(
      manifest
        .filter(({ path }) => path.startsWith('skills/') || (path.startsWith('plugins/installed/') && !/(^|\/)(?:\.mcp|mcp|connectors)\.json$/i.test(path)))
        .map(async (file) => ({
          path: file.path,
          mode: file.mode,
          digest: file.digest,
          bytes: await this.read(file)
        }))
    );
  }

  save() {
    const owner = currentOwnerId();
    const previous = this.writes.get(owner) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(() => this.publish(owner));
    this.writes.set(owner, next);

    return next;
  }

  private async publish(owner: string) {
    const root = ownerDirectory(this.paths.user, owner);
    const config = join(ownerDirectory(this.paths.config, owner), 'settings.json');
    const settings = existsSync(config) ? readFileSync(config, 'utf8') : '{}';
    const row = await this.db.selectFrom('compute_installations').select('manifest').where('owner_id', '=', owner).executeTakeFirst();
    const previous = new Map((JSON.parse(row?.manifest ?? '[]') as FileRecord[]).map((file) => [file.path, file]));
    const files = [...collect(root, 'skills'), ...collect(root, 'plugins/installed'), ...collect(root, 'plugins/marketplaces')];
    if (existsSync(join(root, 'plugins/state.json'))) {
      files.push('plugins/state.json');
    }

    const manifest: FileRecord[] = [];
    for (const path of files) {
      const bytes = readFileSync(checkedPath(root, path));
      const digest = digestOf(bytes);
      const old = previous.get(path);
      const key = old?.digest === digest ? old.key : await this.blobs.put(bytes, { ownerId: owner, contentType: 'application/octet-stream' });
      manifest.push({ path, digest, key, mode: 0o700 });
    }

    const contents = JSON.stringify(manifest);
    const revision = digestOf(Buffer.from(settings + contents));
    const values = { revision, settings, manifest: contents };
    await this.db
      .insertInto('compute_installations')
      .values({ owner_id: owner, ...values })
      .onConflict((conflict) => conflict.column('owner_id').doUpdateSet(values))
      .execute();
  }
}
