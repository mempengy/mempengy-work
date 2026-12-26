import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** One command that tells whether the project is in a good state: type check, lint or tests. */
export interface Check {
  name: string;
  command: string;
  /** Environment variables for the command, from `.pengy/checks.json`. */
  env?: Record<string, string>;
}

const read = (root: string, file: string): string | null => {
  try {
    return readFileSync(join(root, file), 'utf8');
  } catch {
    return null;
  }
};

const has = (root: string, file: string) => existsSync(join(root, file));

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const cleanEnv = (value: unknown): Record<string, string> | undefined => {
  if (!value || typeof value !== 'object') {
    return undefined;
  }

  const entries = Object.entries(value as Record<string, unknown>).filter(([key, value]) => ENV_NAME.test(key) && typeof value === 'string');

  return entries.length ? (Object.fromEntries(entries) as Record<string, string>) : undefined;
};

/**
 * The user's own list, from `.pengy/checks.json` in the project: `{ "env": { "JAVA_HOME": "/path" }, "checks": [{ "name": "test", "command": "make test", "env": { ... } }] }`.
 * `env` at the top applies to every check; a check's own `env` wins.
 */
function configured(root: string): Check[] | null {
  const text = read(root, '.pengy/checks.json');
  if (!text) {
    return null;
  }

  try {
    const file = JSON.parse(text) as { checks?: unknown; env?: unknown };
    const list = file.checks;
    if (!Array.isArray(list)) {
      return null;
    }

    const shared = cleanEnv(file.env);
    const checks = list
      .filter(
        (check): check is Check =>
          !!check && typeof (check as Check).name === 'string' && typeof (check as Check).command === 'string' && !!(check as Check).command.trim()
      )
      .map((check) => {
        const env = { ...shared, ...cleanEnv(check.env) };

        return { name: check.name.trim(), command: check.command.trim(), ...(Object.keys(env).length ? { env } : {}) };
      });

    return checks;
  } catch {
    return null;
  }
}

/** The package manager's command for running a script, from the lockfile in the folder. */
function runnerOf(root: string): string {
  if (has(root, 'pnpm-lock.yaml')) {
    return 'pnpm run';
  }

  if (has(root, 'yarn.lock')) {
    return 'yarn';
  }

  return has(root, 'bun.lockb') || has(root, 'bun.lock') ? 'bun run' : 'npm run';
}

function nodeChecks(root: string): Check[] {
  const text = read(root, 'package.json');
  if (!text) {
    return [];
  }

  let scripts: Record<string, string> = {};
  try {
    scripts = (JSON.parse(text) as { scripts?: Record<string, string> }).scripts ?? {};
  } catch {
    return [];
  }

  const run = runnerOf(root);
  const out: Check[] = [];
  const typecheck = ['typecheck', 'type-check', 'check-types', 'tsc'].find((scriptName) => scripts[scriptName]);
  if (typecheck) {
    out.push({ name: 'typecheck', command: `${run} ${typecheck}` });
  } else if (has(root, 'tsconfig.json') && has(root, 'node_modules/.bin/tsc')) {
    out.push({ name: 'typecheck', command: 'node_modules/.bin/tsc --noEmit' });
  }

  if (scripts.lint) {
    out.push({ name: 'lint', command: `${run} lint` });
  }

  // `npm init` writes a test script that only fails; it is not a check.
  if (scripts.test && !/no test specified/.test(scripts.test)) {
    out.push({ name: 'test', command: `${run} test` });
  }

  return out;
}

function pythonChecks(root: string): Check[] {
  const pyproject = read(root, 'pyproject.toml') ?? '';
  if (!pyproject && !has(root, 'pytest.ini') && !has(root, 'setup.cfg') && !has(root, 'tox.ini')) {
    return [];
  }

  const out: Check[] = [];
  if (/\[tool\.mypy\]/.test(pyproject) || has(root, 'mypy.ini')) {
    out.push({ name: 'typecheck', command: 'python -m mypy .' });
  }

  if (/\[tool\.ruff/.test(pyproject) || has(root, 'ruff.toml') || has(root, '.ruff.toml')) {
    out.push({ name: 'lint', command: 'python -m ruff check .' });
  }

  if (/\[tool\.pytest/.test(pyproject) || has(root, 'pytest.ini') || has(root, 'tests') || has(root, 'test')) {
    out.push({ name: 'test', command: 'python -m pytest -q' });
  }

  return out;
}

const rustChecks = (root: string): Check[] =>
  has(root, 'Cargo.toml')
    ? [
        { name: 'typecheck', command: 'cargo check --all-targets' },
        { name: 'test', command: 'cargo test' }
      ]
    : [];
const goChecks = (root: string): Check[] =>
  has(root, 'go.mod')
    ? [
        { name: 'lint', command: 'go vet ./...' },
        { name: 'test', command: 'go test ./...' }
      ]
    : [];

// Network is off for checks, so the build tools run offline: dependencies must already be in the local cache.
function mavenChecks(root: string): Check[] {
  if (!has(root, 'pom.xml')) {
    return [];
  }

  const mvn = has(root, 'mvnw') ? './mvnw' : 'mvn';

  return [{ name: 'test', command: `${mvn} -B -o -q test` }];
}

function gradleChecks(root: string): Check[] {
  if (!['build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts'].some((fileName) => has(root, fileName))) {
    return [];
  }

  const gradle = has(root, 'gradlew') ? './gradlew' : 'gradle';

  return [{ name: 'test', command: `${gradle} --offline --console=plain test` }];
}

/** What this project can be checked with: the user's `.pengy/checks.json` if there is one, otherwise what its files suggest. */
export function detectChecks(root: string): Check[] {
  return configured(root) ?? [...nodeChecks(root), ...pythonChecks(root), ...rustChecks(root), ...goChecks(root), ...mavenChecks(root), ...gradleChecks(root)];
}

/** Stable discriminator for check IDs; callers append the check's original list position. */
export function checkDetectionSource(root: string): 'configured' | 'detected' {
  return configured(root) ? 'configured' : 'detected';
}
