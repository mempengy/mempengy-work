// The older checks in tools/scripts/ run as part of `npm test`: each must exit 0 and print no line that starts with FAIL.
// They are plain programs (some drive the real agent with a scripted model); new tests belong in tests/ as node:test files.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const dir = join(import.meta.dirname, '..', 'tools', 'scripts');
const scripts = readdirSync(dir)
  .filter((file) => /^test-.*\.ts$/.test(file))
  .sort();

describe('scripts', { concurrency: 6 }, () => {
  for (const file of scripts) {
    test(file.replace(/^test-|\.ts$/g, ''), { timeout: 120_000 }, async () => {
      const result = await run('npx', ['tsx', join(dir, file)], { cwd: join(dir, '..', '..'), maxBuffer: 16 * 1024 * 1024 }).catch((e) => e);
      const out = String(result.stdout ?? '') + String(result.stderr ?? '');
      const failed = out.split('\n').filter((line) => /^FAIL\b/.test(line));
      assert.equal(result.code ?? 0, 0, `exited with ${result.code}\n${out.slice(-1500)}`);
      assert.deepEqual(failed, []);
    });
  }
});
