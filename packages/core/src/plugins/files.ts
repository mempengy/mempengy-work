import { readdirSync, rmSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { copy } from '@mempengy/themes/active';
import { readJson } from '../json-file';

export function removeLinks(dir: string) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isSymbolicLink()) {
      rmSync(path, { force: true });
    } else if (e.isDirectory()) {
      removeLinks(path);
    }
  }
}

export function measure(dir: string): { bytes: number; files: number } {
  let bytes = 0;
  let files = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isSymbolicLink()) {
      throw new Error(copy.system.plugins.hasLink);
    }

    if (e.isDirectory()) {
      const measured = measure(path);
      bytes += measured.bytes;
      files += measured.files;
    } else {
      bytes += statSync(path).size;
      files++;
    }
  }

  return { bytes, files };
}

export const inside = (root: string, path: string) => {
  const fromRoot = relative(resolve(root), resolve(path));

  return fromRoot === '' || (!fromRoot.startsWith('..') && !fromRoot.startsWith(sep) && !/^[A-Za-z]:/.test(fromRoot));
};

export const readOptionalJson = (file: string): Record<string, unknown> | undefined => readJson<Record<string, unknown> | undefined>(file, undefined);

/** `${VAR}` and `${VAR:-default}` from the environment; `${…PLUGIN_ROOT}` is the plugin's own folder. */
export function expand(value: string, root: string, missing: Set<string>): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_m, name: string, dflt?: string) => {
    if (name === 'CLAUDE_PLUGIN_ROOT' || name === 'PENGY_PLUGIN_ROOT') {
      return root;
    }

    const e = process.env[name];
    if (e !== undefined && e !== '') {
      return e;
    }

    if (dflt !== undefined) {
      return dflt;
    }

    missing.add(name);

    return '';
  });
}
