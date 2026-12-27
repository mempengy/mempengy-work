import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';

import { electronBuilderPath, fromRoot, readRepoFile } from '../support/repo-paths';

/** Where CodeGraph's platform package keeps its own dependencies, with electron-builder's macros for the build machine. */
const NESTED = 'node_modules/@colbymchenry/codegraph-${platform}-${arch}/lib/node_modules';

// electron-builder skips any nested node_modules when it copies a package. CodeGraph's platform package keeps web-tree-sitter and the
// grammars in one, so the packaged app failed with "Cannot find module 'web-tree-sitter'" until the folder was copied explicitly.
test('the packaged app gets CodeGraph’s own dependencies, outside app.asar', () => {
  const yml = readRepoFile(electronBuilderPath());

  assert.ok(yml.includes(`  - from: ${NESTED}\n    to: ${NESTED}\n`), 'electron-builder.yml copies the nested node_modules');
  assert.ok(yml.includes("  - 'node_modules/@colbymchenry/codegraph-*/**'"), 'asarUnpack keeps the platform package out of app.asar');
});

test('the installed CodeGraph platform package still keeps web-tree-sitter in the folder that is copied', () => {
  const installed = NESTED.replace('${platform}', process.platform).replace('${arch}', process.arch);

  assert.ok(existsSync(fromRoot(`${installed}/web-tree-sitter/package.json`)), `${installed}/web-tree-sitter`);
});
