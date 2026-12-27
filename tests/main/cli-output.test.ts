import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { test } from 'node:test';
import { createOutputWriter } from '@mempengy/cli/output';
import { exitCodeForOutcome, HEADLESS_SCHEMA_VERSION, type HeadlessRunResult } from '@mempengy/core/headless/runner';

function captureStream() {
  let buffer = '';
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      buffer += chunk.toString('utf8');
      callback();
    }
  });

  return { stream, text: () => buffer };
}

function sampleResult(overrides: Partial<HeadlessRunResult> = {}): HeadlessRunResult {
  return {
    schemaVersion: HEADLESS_SCHEMA_VERSION,
    ended: 'done',
    exitCode: 0,
    workspace: '/tmp/task',
    model: 'anthropic:claude-sonnet-4-6',
    profile: 'base',
    mode: 'code',
    permission: 'auto',
    sandbox: { enabled: false, network: false },
    startedAt: '2026-12-26T00:00:00.000Z',
    finishedAt: '2026-12-26T00:00:05.000Z',
    durationMs: 5000,
    usage: {
      total: { calls: 1, input: 100, output: 20, cached: 0, cacheWrite: 0, unreported: 0 },
      byModel: {},
      peakInputTokens: 100
    },
    stats: {
      toolCalls: 1,
      toolErrors: 0,
      tools: { read_file: 1 },
      compactions: 0,
      loopWarnings: 0,
      loopRefusals: 0
    },
    error: null,
    response: 'All done.',
    ...overrides
  };
}

test('writes events.jsonl, response.md, and result.json to --out directory', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'mempengy-cli-out-'));
  try {
    const stdout = captureStream();
    const stderr = captureStream();
    const writer = createOutputWriter({ outDir, format: 'text', isQuiet: false, isVerbose: false, stdout: stdout.stream, stderr: stderr.stream });

    writer.onEvent({ type: 'run_start', threadId: 't1' });
    writer.onEvent({ type: 'token', ns: [], text: 'All done.' });
    writer.onEvent({ type: 'run_end', threadId: 't1', reason: 'done' });
    writer.finish(sampleResult());

    assert.equal(existsSync(join(outDir, 'events.jsonl')), true);
    assert.equal(existsSync(join(outDir, 'response.md')), true);
    assert.equal(existsSync(join(outDir, 'result.json')), true);

    const events = readFileSync(join(outDir, 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string; ts: string });
    assert.equal(events.length, 3);
    assert.equal(events[0].type, 'run_start');
    assert.equal(typeof events[0].ts, 'string');

    assert.equal(readFileSync(join(outDir, 'response.md'), 'utf8'), 'All done.');

    const savedResult = JSON.parse(readFileSync(join(outDir, 'result.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(savedResult.schemaVersion, 1);
    assert.equal(savedResult.ended, 'done');
    assert.equal(savedResult.exitCode, 0);
    assert.equal('response' in savedResult, false);

    assert.equal(stdout.text(), 'All done.\n');
    assert.equal(stderr.text(), '');
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('formats json and jsonl stdout modes', () => {
  const jsonOut = captureStream();
  const jsonWriter = createOutputWriter({ format: 'json', isQuiet: true, isVerbose: false, stdout: jsonOut.stream });
  jsonWriter.finish(sampleResult());
  const parsed = JSON.parse(jsonOut.text()) as { ended: string; exitCode: number };
  assert.equal(parsed.ended, 'done');
  assert.equal(parsed.exitCode, 0);

  const jsonlOut = captureStream();
  const jsonlWriter = createOutputWriter({ format: 'jsonl', isQuiet: true, isVerbose: false, stdout: jsonlOut.stream });
  jsonlWriter.onEvent({ type: 'run_start', threadId: 't2' });
  jsonlWriter.finish(sampleResult());
  const line = JSON.parse(jsonlOut.text().trim()) as { type: string; threadId: string };
  assert.equal(line.type, 'run_start');
  assert.equal(line.threadId, 't2');
});

test('maps outcomes and signals to documented exit codes', () => {
  assert.equal(exitCodeForOutcome('done'), 0);
  assert.equal(exitCodeForOutcome('error'), 1);
  assert.equal(exitCodeForOutcome('stopped'), 1);
  assert.equal(exitCodeForOutcome('budget'), 3);
  assert.equal(exitCodeForOutcome('asked'), 3);
  assert.equal(exitCodeForOutcome('interrupted'), 3);
  assert.equal(exitCodeForOutcome('timeout'), 124);
  assert.equal(exitCodeForOutcome('stopped', 'SIGINT'), 130);
  assert.equal(exitCodeForOutcome('stopped', 'SIGTERM'), 143);
});
