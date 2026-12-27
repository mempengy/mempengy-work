import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CliUsageError, parseCliArgs, resolvePrompt, resolveWorkspace } from '@mempengy/cli/args';

test('parses top-level flags and explicit run alias identically', () => {
  const topLevel = parseCliArgs(['--workspace', '/tmp', '--model', 'anthropic:claude-sonnet-4-6', '--prompt-file', 'instruction.md', '--out', '/logs/agent']);
  const withSubcommand = parseCliArgs([
    'run',
    '--workspace',
    '/tmp',
    '--model',
    'anthropic:claude-sonnet-4-6',
    '--prompt-file',
    'instruction.md',
    '--out',
    '/logs/agent'
  ]);

  assert.deepEqual(withSubcommand, topLevel);
  assert.equal(topLevel.kind, 'run');
  assert.equal(topLevel.workspace, '/tmp');
  assert.equal(topLevel.model, 'anthropic:claude-sonnet-4-6');
  assert.equal(topLevel.promptFile, 'instruction.md');
  assert.equal(topLevel.outDir, '/logs/agent');
  assert.equal(topLevel.mode, 'code');
  assert.equal(topLevel.permission, 'auto');
  assert.equal(topLevel.sandbox, 'off');
  assert.equal(topLevel.runBudget, 0);
  assert.equal(topLevel.network, false);
  assert.equal(topLevel.format, 'text');
  assert.equal(topLevel.profile, 'auto');
});

test('supports short flags, inline = values, helper models, sandbox on, and run-budget', () => {
  const parsed = parseCliArgs([
    '-C',
    '/repo',
    '-m=openai:gpt-5',
    '-p',
    'fix bug',
    '-o',
    '/out',
    '--sandbox',
    'on',
    '--network',
    '--run-budget',
    '250000',
    '--timeout',
    '120',
    '--format',
    'jsonl',
    '--explore',
    'openai:gpt-5-mini',
    '--build',
    'anthropic:claude-sonnet-4-6',
    '--verbose'
  ]);

  assert.equal(parsed.workspace, '/repo');
  assert.equal(parsed.model, 'openai:gpt-5');
  assert.equal(parsed.prompt, 'fix bug');
  assert.equal(parsed.outDir, '/out');
  assert.equal(parsed.sandbox, 'on');
  assert.equal(parsed.network, true);
  assert.equal(parsed.runBudget, 250000);
  assert.equal(parsed.timeoutSec, 120);
  assert.equal(parsed.format, 'jsonl');
  assert.equal(parsed.helperModels.explore, 'openai:gpt-5-mini');
  assert.equal((parsed.helperModels as Record<string, string>).build, 'anthropic:claude-sonnet-4-6');
  assert.equal(parsed.isVerbose, true);
});

test('falls back to MEMPENGY_MODEL from env', () => {
  const parsed = parseCliArgs(['--prompt', 'hi'], { MEMPENGY_MODEL: 'ollama:qwen3' });
  assert.equal(parsed.model, 'ollama:qwen3');
});

test('handles --help and --version with or without run subcommand', () => {
  assert.equal(parseCliArgs(['--help']).kind, 'help');
  assert.equal(parseCliArgs(['run', '--help']).kind, 'help');
  assert.equal(parseCliArgs(['-h']).kind, 'help');
  assert.equal(parseCliArgs(['--version']).kind, 'version');
  assert.equal(parseCliArgs(['run', '-v']).kind, 'version');
});

test('rejects invalid combinations and values with CliUsageError', () => {
  assert.throws(() => parseCliArgs(['--prompt', 'a', '--prompt-file', 'b.md']), CliUsageError);
  assert.throws(() => parseCliArgs(['--quiet', '--verbose']), CliUsageError);
  assert.throws(() => parseCliArgs(['--sandbox', 'maybe']), CliUsageError);
  assert.throws(() => parseCliArgs(['--format', 'yaml']), CliUsageError);
  assert.throws(() => parseCliArgs(['--timeout', '0']), CliUsageError);
  assert.throws(() => parseCliArgs(['--run-budget', '-5']), CliUsageError);
  assert.throws(() => parseCliArgs(['--unknown']), CliUsageError);
  assert.throws(() => parseCliArgs(['--model']), CliUsageError);
});

test('resolves workspace and prompt from inline, file, and stdin', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mempengy-cli-args-'));
  try {
    const promptPath = join(dir, 'instruction.md');
    writeFileSync(promptPath, 'Solve the task.\n', 'utf8');

    assert.equal(resolveWorkspace(dir).endsWith(dir.split('/').pop()!), true);
    assert.throws(() => resolveWorkspace(join(dir, 'does-not-exist')), CliUsageError);

    assert.equal(resolvePrompt(parseCliArgs(['--prompt', 'inline task'])), 'inline task');
    assert.equal(resolvePrompt(parseCliArgs(['--prompt-file', promptPath])), 'Solve the task.\n');
    assert.equal(
      resolvePrompt(parseCliArgs(['--prompt-file', '-']), () => 'from stdin\n'),
      'from stdin\n'
    );
    assert.equal(
      resolvePrompt(parseCliArgs([]), () => 'piped task\n'),
      'piped task\n'
    );
    assert.throws(() => resolvePrompt(parseCliArgs(['--prompt', '   '])), CliUsageError);
    assert.throws(() => resolvePrompt(parseCliArgs(['--prompt-file', join(dir, 'missing.md')])), CliUsageError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
