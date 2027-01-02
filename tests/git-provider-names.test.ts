// Name ratchet for pluggable git providers: nothing outside the provider features (`packages/features/src/{github,gitlab}/` and
// `packages/shared/src/features/{github,gitlab}/`) may name GitHub or GitLab as a git hosting provider.
// Plugin/skill sources (fetching skills/plugins from GitHub) and OAuth login authenticators are explicitly allowlisted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fromRoot, productSourceFiles } from './support/repo-paths';

const PROVIDER_PATTERN = /\b(?:github|gitlab)\b/i;

/** Files that legitimately reference GitHub/GitLab outside git hosting providers. */
const ALLOWLIST: readonly RegExp[] = [
  // The provider features themselves and their registries.
  /^packages\/features\/src\/(?:github|gitlab)\//,
  /^packages\/shared\/src\/features\/(?:github|gitlab)\//,
  /^packages\/features\/src\/(?:main|renderer)\.ts$/,
  /^packages\/shared\/src\/features\/registry\.ts$/,
  // Plugin and skill marketplace sources (non-goal in the design).
  /^packages\/core\/src\/plugins\//,
  /^packages\/core\/src\/skills(?:-github|-library)?\.ts$/,
  /^packages\/core\/src\/container\/control\/(?:plugins|skills|extension-index|archive-check)\.ts$/,
  /^packages\/core\/src\/container\/runtime\/archives\.ts$/,
  /^packages\/shared\/src\/ipc\/plugins\.ts$/,
  /^packages\/ui\/src\/components\/settings\/(?:skills|skill-github)\.tsx$/,
  /^packages\/ui\/src\/dev\/fake-(?:chats|extensions)\.ts$/,
  // Theme copy for skills/plugins/onboarding (not git hosting).
  /^packages\/themes\/src\/pengy-default\/copy\//,
  // Sensitive path / computer rules / sandbox registry proxy / checks / tools docs.
  /^packages\/shared\/src\/sensitive-paths\.ts$/,
  /^packages\/shared\/src\/features\/computer\/common\/rules\.ts$/,
  /^packages\/core\/src\/sandbox\/registry-proxy\.ts$/,
  /^packages\/core\/src\/checks\//,
  /^packages\/core\/src\/agent\/tools\/(?:artifact-doc-tools|settings-tools|git-tools)\.ts$/,
  /^packages\/core\/src\/agent\/tool-groups\.ts$/,
  // Standard Git LFS object wire-protocol route (`/gitlab-lfs/objects/...`).
  /^packages\/core\/src\/container\/control\/git-lfs\.ts$/,
  // Bundled login authenticators (SSO login, not git hosting).
  /^modules\/authenticator-/,
  // Package manifests / build configs.
  /^apps\/desktop\/electron-builder\.yml$/,
  /^packages\/hub-sdk\/package\.json$/
];

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
}

test('no file outside git provider features names github or gitlab as a git provider', () => {
  const violations: string[] = [];
  for (const file of productSourceFiles()) {
    if (ALLOWLIST.some((pattern) => pattern.test(file))) {
      continue;
    }

    const code = stripComments(readFileSync(fromRoot(file), 'utf8'));
    if (PROVIDER_PATTERN.test(code)) {
      violations.push(file);
    }
  }

  assert.deepEqual(
    violations,
    [],
    'Nothing outside git provider features may name github or gitlab as a git provider. Route through GitHosting / FeatureGitHosting / gitProviderView instead.'
  );
});
