import { execFile } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { extname } from 'node:path';
import { currentOwnerId } from './ownership';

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

/** What a file list holds, gathered in one pass. */
interface Layout {
  languages: Map<string, number>;
  folders: Map<string, Set<string>>;
  topFiles: Set<string>;
  testFolders: Set<string>;
}

function addFile(layout: Layout, file: string) {
  const language = LANGS[extname(file).toLowerCase()];
  if (language) {
    layout.languages.set(language, (layout.languages.get(language) ?? 0) + 1);
  }

  const parts = file.split('/');
  if (parts.length === 1) {
    layout.topFiles.add(file);
  } else {
    addFolders(layout, parts);
  }
}

function addFolders({ folders, testFolders }: Layout, parts: string[]) {
  if (!folders.has(parts[0])) {
    folders.set(parts[0], new Set());
  }

  if (parts.length > 2) {
    folders.get(parts[0])!.add(parts[1]);
  }

  for (let i = 0; i < Math.min(parts.length - 1, 3); i++) {
    if (TESTISH.test(parts[i])) {
      testFolders.add(parts.slice(0, i + 1).join('/'));
    }
  }
}

function folderLines(folders: Layout['folders']): string[] {
  const listed = [...folders].sort((left, right) => left[0].localeCompare(right[0])).slice(0, 25);
  if (!listed.length) {
    return [];
  }

  const lines = listed.map(([folder, subs]) => {
    const shown = [...subs].sort().slice(0, 8);

    return `- ${folder}/${shown.length ? ` (${shown.join(', ')}${subs.size > shown.length ? ', …' : ''})` : ''}`;
  });

  return ['Folders:', ...lines];
}

/** The shape of a file list as a few lines: languages, top-level folders with their own subfolders, notable files, where the tests are. Pure, so it can be tested. */
export function describeLayout(files: string[], rootNames: string[] = []): string {
  const layout: Layout = { languages: new Map(), folders: new Map(), topFiles: new Set(), testFolders: new Set() };
  for (const file of files) {
    addFile(layout, file);
  }

  const lines: string[] = [];
  const ranked = [...layout.languages]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 4)
    .map(([name]) => name);
  if (ranked.length) {
    lines.push(`Languages: ${ranked.join(', ')}.`);
  }

  const notable = NOTABLE.filter((name) => layout.topFiles.has(name) || rootNames.includes(name));
  if (notable.length) {
    lines.push(`Top-level files: ${notable.join(', ')}.`);
  }

  lines.push(...folderLines(layout.folders));
  if (layout.testFolders.size) {
    lines.push(`Tests: ${[...layout.testFolders].sort().slice(0, 6).join(', ')}.`);
  }

  return lines.join('\n').slice(0, MAX_CHARS);
}

/**
 * Recent maps, by user and folder. A map is read off the folder's contents, and two users of one process need not both be able to read a
 * folder of the same path, so one user's map is never given to another.
 */
// oxlint-disable-next-line user-scopes/no-module-state -- keyed by user and folder.
const cache = new Map<string, { at: number; text: string }>();

/**
 * A small map of the project for the system prompt, so the agent starts oriented instead of listing folders. From `git ls-files`
 * (so it skips what git ignores), else the top level of the folder. Counts are left out on purpose: the text changes only when the
 * structure does, which keeps the agent (and the model's prompt cache) from being rebuilt after every new file.
 */
export async function repoMap(root: string): Promise<string> {
  const key = `${currentOwnerId()}\0${root}`;
  const hit = cache.get(key);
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
      .filter((name) => !name.startsWith('.') && name !== 'node_modules')
      .sort()
      .slice(0, 40)
      .join(', ')}.`;
  }

  const text = layout
    ? `<repo_map>\nA quick layout of the project for orientation. It may be out of date; look at the files before relying on it.\n${layout}\n</repo_map>`
    : '';
  cache.set(key, { at: Date.now(), text });

  return text;
}
