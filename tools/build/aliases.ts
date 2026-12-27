/**
 * Vite aliases generated from the `paths` of the root tsconfig.json, so the build and the type checker cannot disagree about where
 * `@mempengy/<name>/*` and the UI's own `@/*` point. The `react` entries are left out: the Preact plugin of the renderer owns them.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

interface Alias {
  find: RegExp;
  replacement: string;
}

function escapeRegularExpression(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function readPathAliases(): Alias[] {
  const tsconfig = JSON.parse(readFileSync(resolve(repositoryRoot, 'tsconfig.json'), 'utf8')) as {
    compilerOptions: { paths: Record<string, string[]> };
  };
  const exactAliases: Alias[] = [];
  const prefixAliases: Alias[] = [];

  for (const [pattern, targets] of Object.entries(tsconfig.compilerOptions.paths)) {
    if (!(pattern.startsWith('@/') || pattern.startsWith('@mempengy/'))) {
      continue;
    }

    if (pattern.endsWith('/*')) {
      const prefix = pattern.slice(0, -1);
      const targetDirectory = resolve(repositoryRoot, targets[0].slice(0, -1));
      prefixAliases.push({ find: new RegExp(`^${escapeRegularExpression(prefix)}`), replacement: `${targetDirectory}/` });
    } else {
      // A path without a star names one file: `@mempengy/hub-sdk` or `@mempengy/<module>/package.json`.
      exactAliases.push({ find: new RegExp(`^${escapeRegularExpression(pattern)}$`), replacement: resolve(repositoryRoot, targets[0]) });
    }
  }

  return [...exactAliases, ...prefixAliases];
}

/** Every `@mempengy/*` package name in the workspace, which a bundler must never treat as an installed dependency. */
export function readWorkspacePackageNames(): string[] {
  const names = new Set<string>();
  for (const alias of readPathAliases()) {
    const source = alias.find.source.replace(/\\(.)/g, '$1');
    const name = /^\^(@mempengy\/[^/$]+)/.exec(source)?.[1];
    if (name !== undefined) {
      names.add(name);
    }
  }

  return [...names];
}
