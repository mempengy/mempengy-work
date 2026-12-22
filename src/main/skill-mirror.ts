import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

/** The start of every skill path the file tools show for a skill kept in app data. Project skills live in the workspace instead. */
const ROUTE = '/skills/';

/** Names, sizes and modification times: enough to tell that a copy is out of date without reading every file. */
function signature(dir: string): string {
  const hash = createHash('sha256');
  const walk = (at: string) => {
    for (const e of readdirSync(at, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.isSymbolicLink()) {
        continue;
      }

      const p = join(at, e.name);
      const s = lstatSync(p);
      hash.update(`${relative(dir, p)}\0${e.isDirectory() ? 'd' : `${s.size}\0${Math.floor(s.mtimeMs / 1000)}`}\n`);
      if (e.isDirectory()) {
        walk(p);
      }
    }
  };

  walk(dir);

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

  /** Makes the copy match these skill paths: copies what is new or changed and deletes everything else. */
  sync(sources: string[]) {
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
      if (existsSync(from)) {
        wanted.set(resolve(this.root, route, ...rest), from);
      }
    }

    mkdirSync(this.root, { recursive: true });
    this.prune(resolve(this.root), [...wanted.keys()]);
    for (const [to, from] of wanted) {
      if (existsSync(to) && signature(to) === signature(from)) {
        continue;
      }

      rmSync(to, { recursive: true, force: true });
      cpSync(from, to, { recursive: true, preserveTimestamps: true, filter: (p) => !lstatSync(p).isSymbolicLink() });
    }
  }

  private prune(dir: string, keep: string[]) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (keep.includes(p)) {
        continue;
      }

      if (e.isDirectory() && keep.some((k) => k.startsWith(p + sep))) {
        this.prune(p, keep);
      } else {
        rmSync(p, { recursive: true, force: true });
      }
    }
  }
}
