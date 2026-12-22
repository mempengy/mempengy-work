import { execFile } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { extname } from 'node:path';

const TTL_MS = 60_000;
const MAX_CHARS = 1800;

const LANGS: Record<string, string> = {
  '.ts': 'TypeScript',
  '.tsx': 'TypeScript',
  '.js': 'JavaScript',
  '.jsx': 'JavaScript',
  '.mjs': 'JavaScript',
  '.py': 'Python',
  '.java': 'Java',
  '.kt': 'Kotlin',
  '.go': 'Go',
  '.rs': 'Rust',
  '.rb': 'Ruby',
  '.php': 'PHP',
  '.cs': 'C#',
  '.c': 'C',
  '.cpp': 'C++',
  '.h': 'C/C++',
  '.swift': 'Swift',
  '.groovy': 'Groovy',
  '.scala': 'Scala',
  '.sh': 'Shell'
};
const NOTABLE = [
  'README.md',
  'package.json',
  'tsconfig.json',
  'pyproject.toml',
  'pom.xml',
  'build.gradle',
  'settings.gradle',
  'Cargo.toml',
  'go.mod',
  'Makefile',
  'Dockerfile',
  'docker-compose.yml',
  'nextflow.config',
  'main.nf'
];
const TESTISH = /^(tests?|__tests__|spec|specs|e2e)$/i;

const gitFiles = (root: string) =>
  new Promise<string[] | null>((resolve) =>
    execFile('git', ['ls-files', '-z'], { cwd: root, timeout: 5000, maxBuffer: 32 << 20 }, (err, out) =>
      resolve(err ? null : String(out).split('\0').filter(Boolean))
    )
  );

/** The shape of a file list as a few lines: languages, top-level folders with their own subfolders, notable files, where the tests are. Pure, so it can be tested. */
export function describeLayout(files: string[], rootNames: string[] = []): string {
  const langs = new Map<string, number>();
  const dirs = new Map<string, Set<string>>();
  const top = new Set<string>();
  const tests = new Set<string>();
  for (const f of files) {
    const l = LANGS[extname(f).toLowerCase()];
    if (l) {
      langs.set(l, (langs.get(l) ?? 0) + 1);
    }

    const parts = f.split('/');
    if (parts.length === 1) {
      top.add(f);
    } else {
      if (!dirs.has(parts[0])) {
        dirs.set(parts[0], new Set());
      }

      if (parts.length > 2) {
        dirs.get(parts[0])!.add(parts[1]);
      }

      for (let i = 0; i < Math.min(parts.length - 1, 3); i++) {
        if (TESTISH.test(parts[i])) {
          tests.add(parts.slice(0, i + 1).join('/'));
        }
      }
    }
  }

  const lines: string[] = [];
  const ranked = [...langs]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 4)
    .map(([n]) => n);
  if (ranked.length) {
    lines.push(`Languages: ${ranked.join(', ')}.`);
  }

  const notable = NOTABLE.filter((n) => top.has(n) || rootNames.includes(n));
  if (notable.length) {
    lines.push(`Top-level files: ${notable.join(', ')}.`);
  }

  const folders = [...dirs].sort((a, b) => a[0].localeCompare(b[0])).slice(0, 25);
  if (folders.length) {
    lines.push('Folders:');
    for (const [d, subs] of folders) {
      const s = [...subs].sort().slice(0, 8);
      lines.push(`- ${d}/${s.length ? ` (${s.join(', ')}${subs.size > s.length ? ', …' : ''})` : ''}`);
    }
  }

  if (tests.size) {
    lines.push(`Tests: ${[...tests].sort().slice(0, 6).join(', ')}.`);
  }

  return lines.join('\n').slice(0, MAX_CHARS);
}

const cache = new Map<string, { at: number; text: string }>();

/**
 * A small map of the project for the system prompt, so the agent starts oriented instead of listing folders. From `git ls-files`
 * (so it skips what git ignores), else the top level of the folder. Counts are left out on purpose: the text changes only when the
 * structure does, which keeps the agent (and the model's prompt cache) from being rebuilt after every new file.
 */
export async function repoMap(root: string): Promise<string> {
  const hit = cache.get(root);
  if (hit && Date.now() - hit.at < TTL_MS) {
    return hit.text;
  }

  let names: string[] = [];
  try {
    names = readdirSync(root);
  } catch {
    return '';
  }

  const files = await gitFiles(root);
  let layout = '';
  if (files?.length) {
    layout = describeLayout(files, names);
  } else if (!files) {
    layout = `Top level: ${names
      .filter((n) => !n.startsWith('.') && n !== 'node_modules')
      .sort()
      .slice(0, 40)
      .join(', ')}.`;
  }

  const text = layout
    ? `<repo_map>\nA quick layout of the project for orientation. It may be out of date; look at the files before relying on it.\n${layout}\n</repo_map>`
    : '';
  cache.set(root, { at: Date.now(), text });

  return text;
}
