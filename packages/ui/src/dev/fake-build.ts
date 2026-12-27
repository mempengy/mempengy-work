// The stand-in agent's delegated edit. See fake-demos.
import type { AgentEvent } from '@mempengy/shared/events';

/** A delegated edit: the builder writes, and the app's checks are added to its line. "build demo fail" fails them. */
export function playBuild(threadId: string, message: string): [number, AgentEvent][] {
  const isFailing = /fail/i.test(message);
  const task = 'tBuild';
  const args = { subagent_type: 'builder', description: 'Add the retry limit to the payment client' };
  const edit = { id: 'w-build', name: 'edit_file', args: { file_path: '/src/payments/client.ts', old_string: 'retry()', new_string: 'retry(3)' } };

  return [
    [200, { type: 'run_start', threadId }],
    [50, { type: 'usage', input: 48_000, limit: 200_000 }],
    [200, { type: 'tool_start', ns: [], call: { id: task, name: 'task', args } }],
    [50, { type: 'sub_model', task, model: 'anthropic:claude-sonnet-5-5' }],
    [300, { type: 'tool_start', ns: ['tools:build'], task, call: edit }],
    [600, { type: 'tool_end', ns: ['tools:build'], task, id: edit.id, name: edit.name, output: 'Edited.' }],
    [
      800,
      { type: 'sub_checks', task, checks: { state: isFailing ? 'failed' : 'passed', summary: isFailing ? '1 of 2 checks failed' : 'All 2 checks passed' } }
    ],
    [100, { type: 'tool_end', ns: [], id: task, name: 'task', output: 'Added the retry limit.' }],
    [400, { type: 'token', ns: [], text: 'The retry limit is in. I read the diff and it is what I asked for.' }],
    [200, { type: 'run_end', threadId, reason: 'done' }]
  ];
}
