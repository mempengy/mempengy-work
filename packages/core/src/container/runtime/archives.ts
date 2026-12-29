// The user's skills and plugins in the container: fetched by hash, unpacked with nothing leaving their folder, and the skills the agent
// made or changed packed and sent back.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, lstatSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import yauzl from 'yauzl';
import yazl from 'yazl';
import { CONTAINER_PATHS, PLUGIN_RECORD_FILE, type ContainerArchive, type ContainerData } from '../protocol';
import type { InstalledRecord } from '../../plugins/records';
import type { ControlSession } from './session';

export const ARCHIVE_LIMITS = { bytes: 20_000_000, unpackedBytes: 100_000_000, files: 5000 };

const isSafeName = (name: string) => /^[A-Za-z0-9@][A-Za-z0-9@._-]{0,150}$/.test(name);

/** Where in the folder an entry goes, or nothing for one that would leave it. */
function placeOf(name: string): string | undefined {
  const path = posix.normalize(name);
  const isOutside = name.includes('\\') || name.includes('\0') || posix.isAbsolute(name) || name.split('/').includes('..') || path.startsWith('..');

  return isOutside ? undefined : path;
}

/** Unpacks a zip into a folder that does not exist yet. A link, a path that leaves it or too much content refuses the whole archive. */
export async function unpackArchive(archive: Uint8Array, into: string, limits = ARCHIVE_LIMITS): Promise<void> {
  const zip = await yauzl.fromBufferPromise(Buffer.from(archive), { lazyEntries: true, strictFileNames: true });
  let bytes = 0;
  let files = 0;
  mkdirSync(into, { recursive: true });
  for await (const entry of zip.eachEntry()) {
    const mode = entry.externalFileAttributes >>> 16;
    const path = placeOf(entry.fileName);
    if (path === undefined || (mode & 0o170000) === 0o120000) {
      throw new Error(`The archive holds something that is not allowed: ${entry.fileName}`);
    }

    bytes += entry.uncompressedSize;
    files++;
    if (bytes > limits.unpackedBytes || files > limits.files) {
      throw new Error('The archive is too large.');
    }

    const target = join(into, path);
    if (entry.fileName.endsWith('/')) {
      mkdirSync(target, { recursive: true });
      continue;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of await zip.openReadStreamPromise(entry)) {
      chunks.push(chunk as Buffer);
    }

    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, Buffer.concat(chunks), { mode: mode & 0o111 ? 0o755 : 0o644 });
  }
}

/** The files of a folder, in a set order. Links are left out: what they point at is not the folder's. */
function filesOf(dir: string, prefix = ''): string[] {
  return readdirSync(join(dir, prefix), { withFileTypes: true })
    .flatMap((entry) => {
      const path = posix.join(prefix, entry.name);
      if (entry.isDirectory()) {
        return filesOf(dir, path);
      }

      return entry.isFile() ? [path] : [];
    })
    .sort();
}

/** What a folder holds, to tell whether it changed. */
export function fingerprintOf(dir: string): string {
  const hash = createHash('sha256');
  for (const path of filesOf(dir)) {
    const file = join(dir, path);
    hash.update(`${path}\0${lstatSync(file).mode & 0o111 ? 'x' : '-'}\0${statSync(file).size}\0`).update(readFileSync(file));
  }

  return hash.digest('hex');
}

export async function packFolder(dir: string): Promise<Uint8Array> {
  const zip = new yazl.ZipFile();
  let bytes = 0;
  for (const path of filesOf(dir)) {
    const content = readFileSync(join(dir, path));
    bytes += content.length;
    if (bytes > ARCHIVE_LIMITS.unpackedBytes) {
      throw new Error('The folder is too large to keep.');
    }

    // The same content packs to the same bytes, so its hash says whether it changed.
    zip.addBuffer(content, path, { mtime: new Date(0), mode: lstatSync(join(dir, path)).mode & 0o111 ? 0o100755 : 0o100644, forceDosTimestamp: true });
  }

  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream) {
    chunks.push(chunk as Buffer);
  }

  return Buffer.concat(chunks);
}

export interface ArchiveFolders {
  /** `<skills>/<name>/SKILL.md` */
  skills: string;
  /** The plugin manager's root: `installed/<folder>` and `state.json`. */
  plugins: string;
}

/**
 * Keeps the folders as the control plane lists them. It remembers what it unpacked, so that it can tell what the agent changed since:
 * that is sent back, and never overwritten by the copy it replaces.
 */
export class ArchiveSync {
  private readonly unpacked = new Map<string, { hash: string; fingerprint: string }>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly session: ControlSession,
    private readonly controlData: ContainerData,
    private readonly folders: ArchiveFolders
  ) {}

  private inTurn<Result>(work: () => Promise<Result>): Promise<Result> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);

    return next;
  }

  private folderOf({ kind, name }: Pick<ContainerArchive, 'kind' | 'name'>): string {
    return kind === 'skill' ? join(this.folders.skills, name) : join(this.folders.plugins, 'installed', name);
  }

  private async fetch(hash: string): Promise<Uint8Array> {
    const response = await this.session.request(`${CONTAINER_PATHS.archives}/${hash}`);
    const archive = new Uint8Array(await response.arrayBuffer());
    if (archive.length > ARCHIVE_LIMITS.bytes || createHash('sha256').update(archive).digest('hex') !== hash) {
      throw new Error('The archive is not the one that was listed.');
    }

    return archive;
  }

  /** Brings the folders up to date. One archive that cannot be taken is reported and the rest go on. */
  apply(listed: ContainerArchive[]): Promise<void> {
    return this.inTurn(async () => {
      const records: InstalledRecord[] = [];
      for (const archive of listed) {
        if (!isSafeName(archive.name) || !/^[a-f0-9]{64}$/.test(archive.hash)) {
          console.warn(`[container] An archive with an unusable name is left out.`);
          continue;
        }

        try {
          await this.take(archive);
          if (archive.kind === 'plugin') {
            const record = JSON.parse(readFileSync(join(this.folderOf(archive), PLUGIN_RECORD_FILE), 'utf8')) as InstalledRecord;
            records.push({ ...record, folder: archive.name, enabled: archive.isEnabled });
          }
        } catch (error) {
          console.warn(`[container] Could not take ${archive.kind} ${archive.name}: ${(error as Error).message}`);
        }
      }

      const keys = new Set(listed.map(({ kind, name }) => `${kind}/${name}`));
      for (const key of this.unpacked.keys()) {
        if (!keys.has(key)) {
          const [kind, name] = key.split('/') as ['skill' | 'plugin', string];
          rmSync(this.folderOf({ kind, name }), { recursive: true, force: true });
          this.unpacked.delete(key);
        }
      }

      mkdirSync(this.folders.plugins, { recursive: true });
      writeFileSync(join(this.folders.plugins, 'state.json'), JSON.stringify({ marketplaces: [], installed: records }));
    });
  }

  private async take(archive: ContainerArchive): Promise<void> {
    const key = `${archive.kind}/${archive.name}`;
    const folder = this.folderOf(archive);
    if (this.unpacked.get(key)?.hash === archive.hash && existsSync(folder)) {
      return;
    }

    const content = await this.fetch(archive.hash);
    const staging = `${folder}.unpacking`;
    rmSync(staging, { recursive: true, force: true });
    try {
      await unpackArchive(content, staging);
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      throw error;
    }

    rmSync(folder, { recursive: true, force: true });
    renameSync(staging, folder);
    this.unpacked.set(key, { hash: archive.hash, fingerprint: fingerprintOf(folder) });
  }

  /** Sends the skills the agent made, changed or removed. */
  sendSkillChanges(): Promise<void> {
    return this.inTurn(async () => {
      const present = existsSync(this.folders.skills)
        ? readdirSync(this.folders.skills, { withFileTypes: true }).filter(
            (entry) => entry.isDirectory() && isSafeName(entry.name) && existsSync(join(this.folders.skills, entry.name, 'SKILL.md'))
          )
        : [];
      for (const { name } of present) {
        const fingerprint = fingerprintOf(join(this.folders.skills, name));
        if (this.unpacked.get(`skill/${name}`)?.fingerprint !== fingerprint) {
          const { hash } = await this.controlData.setup.putSkill(name, await packFolder(join(this.folders.skills, name)));
          this.unpacked.set(`skill/${name}`, { hash, fingerprint });
        }
      }

      for (const key of this.unpacked.keys()) {
        const [kind, name] = key.split('/');
        if (kind === 'skill' && !present.some((entry) => entry.name === name)) {
          await this.controlData.setup.removeSkill(name);
          this.unpacked.delete(key);
        }
      }
    });
  }
}
