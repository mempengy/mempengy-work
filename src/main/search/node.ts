import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, matchesGlob, relative } from 'node:path';
import { DEFAULT_LIMIT, MAX_CHARS, MAX_FILES } from './ripgrep';
import type { FilesQuery, FilesResult, SearchBackend, SearchResult, TextQuery } from './types';

const SKIP = new Set(['.git', 'node_modules', '.DS_Store', '.venv', 'venv', '__pycache__', 'dist', 'out', 'build', '.next']);
const MAX_WALK = 20_000;
const MAX_FILE_BYTES = 1024 * 1024;

function* walk(root: string, start: string): Generator<string> {
  let seen = 0;
  const stack = [start];
  while (stack.length && seen < MAX_WALK) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const e of entries.sort((left, right) => right.name.localeCompare(left.name))) {
      if (SKIP.has(e.name)) {
        continue;
      }

      const full = join(dir, e.name);
      if (e.isDirectory()) {
        stack.push(full);
      } else if (e.isFile() && ++seen <= MAX_WALK) {
        yield relative(root, full);
      }
    }
  }
}

const globOk = (path: string, glob?: string) => {
  if (!glob) {
    return true;
  }

  try {
    return matchesGlob(path, glob) || matchesGlob(path, `**/${glob}`);
  } catch {
    return true;
  }
};

/** A slow, dependency-free search for when no ripgrep can run. It skips common build and dependency folders and does not read .gitignore. */
export class NodeBackend implements SearchBackend {
  readonly name = 'node';

  async text(root: string, query: TextQuery): Promise<SearchResult> {
    const re = new RegExp(query.fixed ? query.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : query.pattern, query.ignoreCase ? 'i' : '');
    const limit = Math.max(1, Math.min(query.limit ?? DEFAULT_LIMIT, 1000));
    const out: string[] = [];
    let matches = 0;
    let chars = 0;
    let truncated = false;
    const start = join(root, query.path || '.');
    const single = statSync(start).isFile();
    const paths = single ? [relative(root, start)] : walk(root, start);
    outer: for (const path of paths) {
      if (!globOk(path, query.glob)) {
        continue;
      }

      let text: string;
      try {
        if (statSync(join(root, path)).size > MAX_FILE_BYTES) {
          continue;
        }

        text = readFileSync(join(root, path), 'utf8');
      } catch {
        continue;
      }

      if (text.includes('\0')) {
        continue;
      }

      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (!re.test(lines[i])) {
          continue;
        }

        const line = `${path}:${i + 1}:${lines[i].slice(0, 300)}`;
        if (matches >= limit || chars + line.length + 1 > MAX_CHARS) {
          truncated = true;
          break outer;
        }

        matches++;
        out.push(line);
        chars += line.length + 1;
      }
    }

    return { text: out.join('\n'), matches, truncated };
  }

  async files(root: string, query: FilesQuery): Promise<FilesResult> {
    const limit = Math.min(query.limit ?? MAX_FILES, query.maxLimit ?? MAX_FILES);
    const all: string[] = [];
    for (const path of walk(root, join(root, query.path || '.'))) {
      if (globOk(path, query.glob)) {
        all.push(path);
      }
    }

    all.sort();

    return { files: all.slice(0, limit), truncated: all.length > limit };
  }
}
