// Finding the nested instruction files that apply below a folder's root: the part of scoped instructions that reads the files, so it
// runs where they are.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, realpathSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { rootFor } from '../agent/roots';
import { MAX_INSTRUCTIONS, PROJECT_FILE, PROJECT_FILE_ALIASES } from '../instructions';
import type { ScopedInstruction, ScopedTargetKind } from './types';

const inside = (path: string, base: string): boolean => {
  const rest = relative(base, path);

  return rest === '' || (!rest.startsWith('..') && !isAbsolute(rest));
};

/** Resolve only instructions that apply below the already-loaded root instructions. */
export function resolveScopedInstructions(mainRoot: string, addedRoots: string[], givenPath: string, targetKind: ScopedTargetKind): ScopedInstruction[] {
  const selection = rootFor(mainRoot, addedRoots, givenPath);
  let permittedRoot: string;
  let rootPath: string;
  try {
    permittedRoot = realpathSync(selection.root);
    const given = selection.added ? selection.path : givenPath.replace(/^[/\\]+/, '');
    rootPath = resolve(permittedRoot, given || '.');
    if (!inside(rootPath, permittedRoot)) {
      return [];
    }
  } catch {
    return [];
  }

  // Virtual app routes are not project paths. `.git` is never a source of local guidance.
  const relativeTarget = relative(permittedRoot, rootPath);
  const targetParts = relativeTarget.split(sep);
  if (targetParts.some((part) => part === '.git') || ['conversation_history', 'large_tool_results', 'skills'].includes(targetParts[0])) {
    return [];
  }

  let start = targetKind === 'file' ? dirname(rootPath) : rootPath;
  if (!inside(start, permittedRoot)) {
    return [];
  }

  // A new file or directory has no local rule yet; start at its nearest existing directory.
  while (!existsSync(start)) {
    const parent = dirname(start);
    if (parent === start || !inside(parent, permittedRoot)) {
      return [];
    }

    start = parent;
  }

  try {
    const stat = lstatSync(start);
    if (!stat.isDirectory()) {
      return [];
    }

    start = realpathSync(start);
    if (!inside(start, permittedRoot)) {
      return [];
    }
  } catch {
    return [];
  }

  const directories: string[] = [];
  for (let directory = start; inside(directory, permittedRoot) && directory !== permittedRoot; directory = dirname(directory)) {
    try {
      const realDirectory = realpathSync(directory);
      if (!inside(realDirectory, permittedRoot)) {
        break;
      }

      if (realDirectory !== directory) {
        directory = realDirectory;
      }

      directories.push(directory);
    } catch {
      break;
    }
  }

  directories.reverse();

  const found: { instruction: Omit<ScopedInstruction, 'text' | 'truncated'>; sourceText: string }[] = [];
  for (const directory of directories) {
    let instructionPath: string | undefined;
    for (const name of [PROJECT_FILE, ...PROJECT_FILE_ALIASES]) {
      const candidate = resolve(directory, name);
      try {
        const stat = lstatSync(candidate);
        if (!stat.isFile() && !stat.isSymbolicLink()) {
          continue;
        }

        if (!inside(realpathSync(candidate), permittedRoot)) {
          continue;
        }

        instructionPath = candidate;
        break;
      } catch {
        // Missing or unreadable candidate; continue to the documented alias.
      }
    }

    if (!instructionPath) {
      continue;
    }

    try {
      const content = readFileSync(instructionPath, 'utf8');
      const relDirectory = relative(permittedRoot, directory) || '.';
      found.push({
        instruction: {
          root: selection.root,
          directory: relDirectory,
          path: instructionPath,
          version: createHash('sha256').update(content).digest('hex')
        },
        sourceText: content
      });
    } catch {
      // A file may disappear or become unreadable between its safety check and read.
    }
  }

  // Spend the shared budget from the target outward so the closest rules survive overflow.
  let remaining = MAX_INSTRUCTIONS;
  const textByPath = new Map<string, { text: string; truncated: boolean }>();
  for (const item of [...found].reverse()) {
    const text = item.sourceText.slice(0, remaining);
    remaining -= text.length;
    textByPath.set(item.instruction.path, { text, truncated: text.length < item.sourceText.length });
  }

  return found.map(({ instruction }) => ({
    ...instruction,
    ...(textByPath.get(instruction.path) ?? { text: '', truncated: true })
  }));
}
