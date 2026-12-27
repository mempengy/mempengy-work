import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, readdir, rm } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';

/** The start of every skill path the file tools show for a skill kept in app data. Project skills live in the workspace instead. */
const ROUTE = '/skills/';

async function isDirectory(path: string) {
  try {
    const stats = await lstat(path);

    return stats.isDirectory();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }

    throw error;
  }
}

/** Names, sizes and modification times: enough to tell that a copy is out of date without reading every file. */
async function signature(dir: string): Promise<string> {
  const hash = createHash('sha256');
  const walk = async (at: string) => {
    const entries = await readdir(at, { withFileTypes: true });
    for (const e of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (e.isSymbolicLink()) {
        continue;
      }

      const path = join(at, e.name);
      const stats = await lstat(path);
      hash.update(`${relative(dir, path)}\0${e.isDirectory() ? 'd' : `${stats.size}\0${Math.floor(stats.mtimeMs / 1000)}`}\n`);
      if (e.isDirectory()) {
        await walk(path);
      }
    }
  };

  await walk(dir);

  return hash.digest('hex');
}

/**
 * A copy of the enabled skills where shell commands can run their scripts. The originals are in app data, which the sandbox
 * hides, and behind paths only the file tools know. The copy sits outside every workspace, so the sandbox can read it but not
 * write it, and it keeps the same layout: `/skills/<rest>` for the file tools is `<root>/<rest>` for the shell.
 */
export class SkillMirror {
  constructor(
    readonly root: string,
    /** The real folder behind each route, keyed by the part after `/skills/`, such as `user` or `plugins`. */
    private origins: Record<string, string>
  ) {}

  private pending = Promise.resolve();

  // Changes, startup and the first run can overlap. Only one writer may prune or copy at a time.
  sync(sources: string[]) {
    const task = this.pending.then(() => this.update(sources));
    this.pending = task.catch(() => undefined);

    return task;
  }

  /** Makes the copy match these skill paths: copies what is new or changed and deletes everything else. */
  private async update(sources: string[]) {
    const wanted = new Map<string, string>();
    for (const source of sources) {
      if (!source.startsWith(ROUTE)) {
        continue;
      }

      const [route, ...rest] = source.slice(ROUTE.length).split('/').filter(Boolean);
      const origin = this.origins[route];
      if (!origin || !rest.length || rest.includes('..')) {
        continue;
      }

      const from = join(origin, ...rest);
      if (await isDirectory(from)) {
        wanted.set(resolve(this.root, route, ...rest), from);
      }
    }

    await mkdir(this.root, { recursive: true });
    await this.prune(resolve(this.root), [...wanted.keys()]);
    for (const [to, from] of wanted) {
      if ((await isDirectory(to)) && (await signature(to)) === (await signature(from))) {
        continue;
      }

      await rm(to, { recursive: true, force: true });
      await cp(from, to, {
        recursive: true,
        preserveTimestamps: true,
        filter: async (path) => {
          const stats = await lstat(path);

          return !stats.isSymbolicLink();
        }
      });
    }
  }

  private async prune(dir: string, keep: string[]) {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (keep.includes(path)) {
        continue;
      }

      if (e.isDirectory() && keep.some((kept) => kept.startsWith(path + sep))) {
        await this.prune(path, keep);
      } else {
        await rm(path, { recursive: true, force: true });
      }
    }
  }
}
