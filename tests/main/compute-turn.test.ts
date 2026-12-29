import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createComputeRuntime, createLinkPair, RemoteRuntime } from '@mempengy/core/workspace/remote';
import { runWithLease } from '@mempengy/core/run-lease-context';
import type { Turn, TurnHandler } from '@mempengy/core/workspace/remote/turns';
import { ORCHESTRATOR_OFF } from '@mempengy/shared/ipc';
import type { AgentEvent } from '@mempengy/shared/events';

test('compute runs the agent and restores a checkpoint on another computer', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'compute-turn-'));
  const workspace = join(directory, 'project');
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const turn: Turn = {
    options: { threadId: 'chat', model: 'test', workspace, permission: 'auto', sandbox: { enabled: false, network: false } },
    input: { kind: 'send', content: 'write a file' },
    saved: { storage: {}, writes: {}, latest: null },
    models: { test: { limit: 32000, vision: false, toolImages: false } },
    instructions: '',
    orchestrator: ORCHESTRATOR_OFF,
    helperModels: {},
    allowedCommands: [],
    isPlanning: false,
    hasNetwork: false
  };
  const events: AgentEvent[] = [];
  let calls = 0;
  const handle: TurnHandler = async (request, send) => {
    if (request.kind === 'event') {
      events.push(request.event);
    }

    if (request.kind === 'checkpoint') {
      turn.saved = request.saved;
    }

    if (request.kind === 'model') {
      if (calls++ === 0) {
        assert.ok(request.tools.some((tool) => (tool as { function: { name: string } }).function.name === 'bash'));
        send({ content: '', tool_call_chunks: [{ id: 'call', name: 'bash', args: JSON.stringify({ command: 'echo hello > result' }), index: 0 }] });
      } else {
        send({ content: 'Done' });
      }
    }

    return [];
  };

  for (const epoch of [1, 2]) {
    const { runtime } = createComputeRuntime({ dataDir: join(directory, String(epoch)) });
    const control = new RemoteRuntime();
    const [server, computer] = createLinkPair();
    control.attach(server);
    runtime.attach(computer);
    try {
      await runWithLease({ threadId: 'chat', epoch }, () => control.runTurn(turn, handle, new AbortController().signal));
      assert.deepEqual(events.at(-1), { type: 'run_end', threadId: 'chat', reason: 'done' });
      assert.ok(turn.saved.latest);
    } finally {
      runtime.stop();
      control.close();
    }
  }

  assert.equal(readFileSync(join(workspace, 'result'), 'utf8'), 'hello\n');
  assert.equal(calls, 3);
});

test('a temporary compute turn checks unsaved work and publishes outputs before finishing', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'compute-guards-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const turn: Turn = {
    options: { threadId: 'chat', model: 'test', workspace: join(directory, 'project'), mode: 'code', permission: 'auto' },
    input: { kind: 'send', content: 'finish the work' },
    saved: { storage: {}, writes: {}, latest: null },
    models: { test: { limit: 32000, vision: false, toolImages: false } },
    instructions: '',
    orchestrator: ORCHESTRATOR_OFF,
    helperModels: {},
    allowedCommands: [],
    isPlanning: false,
    hasNetwork: false,
    unsavedBranch: 'pengy/chat',
    publishesOutputs: true
  };
  let models = 0;
  let checks = 0;
  let publications = 0;
  let freshChecks = 0;
  const handle: TurnHandler = async (request, send) => {
    switch (request.kind) {
      case 'model':
        models++;
        send({ content: 'Done' });

        return;
      case 'unsaved-work':
        checks++;

        return checks === 1 ? [{ folder: '/project', branch: 'main', dirtyFiles: 1, unpushedCommits: 0, hasRemote: false }] : [];
      case 'publish-outputs':
        publications++;

        return { published: [], problems: [] };
      case 'fresh-computer':
        freshChecks++;

        return true;
      case 'steer':
        return [];
    }
  };

  const { runtime } = createComputeRuntime({ dataDir: join(directory, 'compute') });
  const control = new RemoteRuntime();
  const [server, computer] = createLinkPair();
  control.attach(server);
  runtime.attach(computer);

  try {
    await runWithLease({ threadId: 'chat', epoch: 1 }, () => control.runTurn(turn, handle, new AbortController().signal));
    assert.equal(models, 2);
    assert.equal(checks, 2);
    assert.ok(publications > 0);
    assert.equal(freshChecks, 1);
  } finally {
    runtime.stop();
    control.close();
  }
});
