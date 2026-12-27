import { tool } from 'langchain';
import { z } from 'zod';
import { errorMessage } from '@mempengy/shared/errors';
import type { JobInfo } from '@mempengy/shared/ipc/chats';
import { DEFAULT_SANDBOX_SETTINGS, type SandboxSettings } from '../../sandbox';
import type { NetworkApprovals } from '../network-approvals';
import { blockedHintMessage, withChatNetwork } from './shell-tools';
import { threadOf, type ToolConfig } from './tool-helpers';
import { writableFoldersOf } from '../roots';
import type { WorkspaceJobs } from '../../workspace';

const ago = (time: number) => `${Math.max(0, Math.round((Date.now() - time) / 1000))}s`;
const line = (j: { id: string; name: string; status: string; exitCode: number | null; startedAt: number; endedAt: number | null }) =>
  `${j.id} "${j.name}" ${j.status}${j.exitCode !== null ? ` (exit ${j.exitCode})` : ''}, ${ago(j.startedAt)}${j.endedAt ? ` run` : ' so far'}`;

/** The longest one wait may take: under the 60 s a bash call is allowed, so a wait never looks like a hang. */
export const MAX_WAIT_SEC = 50;

/** Waits until `done()` is true, the time is up or the run is stopped. Polls, since a job has no completion event to subscribe to. */
export async function waitUntil(done: () => boolean | Promise<boolean>, seconds: number | undefined, signal?: AbortSignal, step = 250): Promise<void> {
  const end = Date.now() + Math.min(Math.max(seconds ?? 0, 0), MAX_WAIT_SEC) * 1000;
  while (!(await done()) && Date.now() < end && !signal?.aborted) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(step, Math.max(1, end - Date.now()))));
  }
}

/** Whether the job is still running now. A job that cannot be found is not. */
async function isRunning(jobs: WorkspaceJobs, jobId: string): Promise<boolean> {
  const job = await jobs.get(jobId);

  return job?.status === 'running';
}

/** Whether the job has printed anything since `from`. */
async function hasOutputSince(jobs: WorkspaceJobs, jobId: string, from: number): Promise<boolean> {
  const output = await jobs.output(jobId, from);

  return output.text.length > 0;
}

/** A job the agent has seen end is not news to it any more. */
function markSeen(jobs: WorkspaceJobs, seen: { id: string; status: string }[]) {
  return jobs.markTold(seen.filter((job) => job.status !== 'running').map((job) => job.id));
}

const waitArg = z.number().min(1).max(MAX_WAIT_SEC).optional();

interface JobToolResult {
  text: string;
  artifact: Record<string, unknown>;
}

function safeJobResult<Args>(run: (args: Args, config: ToolConfig) => Promise<JobToolResult>) {
  return async (args: Args, config: ToolConfig): Promise<[string, Record<string, unknown>]> => {
    try {
      const result = await run(args, config);

      return [result.text, result.artifact];
    } catch (error) {
      return [`Error: ${errorMessage(error)}`, {}];
    }
  };
}

function statusArtifact(job: Pick<JobInfo, 'id' | 'status' | 'exitCode' | 'startedAt' | 'endedAt'>) {
  return { id: job.id, status: job.status, exitCode: job.exitCode, startedAt: job.startedAt, endedAt: job.endedAt };
}

export interface JobToolPolicy {
  getSandboxSettings?: (threadId?: string) => SandboxSettings;
  /** Whether the chat gets a turn when one of its jobs ends. */
  canWake?: (threadId: string) => boolean;
  networkApprovals?: Pick<NetworkApprovals, 'isAllowed'>;
}

function startJobTool(jobs: WorkspaceJobs, rootOf: (threadId: string) => Promise<string | null> | string | null, policy: JobToolPolicy) {
  return tool(
    safeJobResult(async (input: { command: string; name?: string; network?: boolean; listen?: boolean; unsandboxed?: boolean }, config) => {
      const threadId = threadOf(config);
      const cwd = await rootOf(threadId);
      if (!cwd) {
        throw new Error('This chat has no working folder.');
      }

      const sandbox = policy.getSandboxSettings?.(threadId) ?? DEFAULT_SANDBOX_SETTINGS;
      const args = withChatNetwork(!!policy.networkApprovals?.isAllowed(threadId), sandbox, input);
      const j = await jobs.start(threadId, cwd, args.command, {
        name: args.name,
        sandbox,
        call: { network: args.network, listen: args.listen, unsandboxed: args.unsandboxed, folders: writableFoldersOf(config) }
      });

      const text = policy.canWake?.(threadId)
        ? `Started job ${j.id}. It keeps running while you work, and you are told when it ends: if you have nothing else to do until then, end your turn instead of polling. Read its output with bash_output.`
        : `Started job ${j.id}. It keeps running while you work; read it with bash_output and check it with bash_status.`;

      return { text, artifact: { jobStart: statusArtifact(j) } };
    }),
    {
      name: 'bash_start',
      responseFormat: 'content_and_artifact',
      description:
        'Start a shell command in the background and return at once with a job id. Use it for anything that takes more than about a minute or never ends (builds, test suites, dev servers, watchers). Runs in the workspace sandbox with network access disabled by default. A server needs listen: true to accept connections; open it afterwards at http://localhost in the browser. Set network: true or unsandboxed: true only when needed (the user may be asked to approve any of these). The user sees it under Background tasks. For quick commands use bash instead.',
      schema: z.object({
        command: z.string().describe('The shell command'),
        name: z.string().optional().describe('A short label for the user, such as "Build" or "Dev server"'),
        network: z
          .boolean()
          .optional()
          .describe('Request network access for this background job (default false). The user may be asked to approve it when network is disabled.'),
        listen: z
          .boolean()
          .optional()
          .describe(
            'Let this job accept connections, such as a dev server (default false). It cannot make connections with this alone. Devices on the local network may be able to reach it. The user may be asked to approve it.'
          ),
        unsandboxed: z
          .boolean()
          .optional()
          .describe(
            'Request running outside the sandbox for this background job (default false). The user may be asked to approve it when the sandbox is enabled.'
          )
      })
    }
  );
}

function jobStatusTool(jobs: WorkspaceJobs) {
  return tool(
    safeJobResult<{ job_id?: string; wait_seconds?: number }>(async ({ job_id, wait_seconds }, config) => {
      const threadId = threadOf(config);
      if (job_id) {
        const found = await jobs.get(job_id);
        if (!found || found.threadId !== threadId) {
          throw new Error('No such job in this chat.');
        }

        await waitUntil(async () => !(await isRunning(jobs, job_id)), wait_seconds, config?.signal);
        const j = (await jobs.get(job_id)) ?? found;
        await markSeen(jobs, [j]);

        return { text: line(j), artifact: { jobStatus: statusArtifact(j) } };
      }

      const listed = await jobs.list(threadId);
      await markSeen(jobs, listed);

      return {
        text: listed.length ? listed.map(line).join('\n') : 'No background jobs in this chat.',
        artifact: { jobStatuses: listed.map(statusArtifact) }
      };
    }),
    {
      name: 'bash_status',
      responseFormat: 'content_and_artifact',
      description: `Status of one background job, or of all this chat's jobs when job_id is left out. With job_id and wait_seconds (up to ${MAX_WAIT_SEC}) it waits for the job to finish and returns early when it does; use that instead of sleeping in bash, and only when you need the result before you can go on.`,
      schema: z.object({ job_id: z.string().optional(), wait_seconds: waitArg.describe('Wait up to this long for the job to finish.') })
    }
  );
}

function jobOutputTool(jobs: WorkspaceJobs) {
  return tool(
    safeJobResult<{ job_id: string; from?: number; wait_seconds?: number }>(async ({ job_id, from, wait_seconds }, config) => {
      const found = await jobs.get(job_id);
      if (!found || found.threadId !== threadOf(config)) {
        throw new Error('No such job in this chat.');
      }

      // Nothing new yet: wait for output or for the job to end.
      await waitUntil(async () => !(await isRunning(jobs, job_id)) || (await hasOutputSince(jobs, job_id, from ?? 0)), wait_seconds, config?.signal);
      const output = await jobs.output(job_id, from ?? 0);
      const j = (await jobs.get(job_id)) ?? found;
      await markSeen(jobs, [j]);
      const text = output.text.length > 20_000 ? `...${output.text.slice(-20_000)}` : output.text;
      const hint = (await jobs.isListenBlocked(job_id)) ? blockedHintMessage('listen') : '';

      return {
        text: `${output.skipped ? `[${output.skipped} earlier bytes were dropped]\n` : ''}${text || '(no new output)'}\n[status: ${j.status}${j.exitCode !== null ? `, exit ${j.exitCode}` : ''}; next offset ${output.next}]${hint}`,
        artifact: { jobStatus: statusArtifact(j) }
      };
    }),
    {
      name: 'bash_output',
      responseFormat: 'content_and_artifact',
      description: `Read output of a background job from a byte offset. Pass the "next offset" from the last read to get only new output. With wait_seconds (up to ${
        MAX_WAIT_SEC
      }) and nothing new yet, it waits for new output or for the job to end.`,
      schema: z.object({
        job_id: z.string(),
        from: z.number().optional().describe('Byte offset, default 0'),
        wait_seconds: waitArg.describe('Wait up to this long for new output.')
      })
    }
  );
}

function killJobTool(jobs: WorkspaceJobs) {
  return tool(
    safeJobResult<{ job_id: string }>(async ({ job_id }, config) => {
      const j = await jobs.get(job_id);
      if (!j || j.threadId !== threadOf(config)) {
        throw new Error('No such job in this chat.');
      }

      await jobs.kill(job_id);
      const stopped = await jobs.get(job_id);

      return { text: `Stopping job ${job_id}.`, artifact: stopped ? { jobStatus: statusArtifact(stopped) } : {} };
    }),
    {
      name: 'bash_kill',
      responseFormat: 'content_and_artifact',
      description: 'Stop a background job and its child processes.',
      schema: z.object({ job_id: z.string() })
    }
  );
}

/**
 * Long commands that outlive one tool call: a build, a dev server, a test run. The command runs in the chat's folder
 * inside the configured sandbox. Output is read in pieces, by offset, so a chatty job never floods the conversation.
 */
export function jobTools(jobs: WorkspaceJobs, rootOf: (threadId: string) => Promise<string | null> | string | null, policy: JobToolPolicy = {}) {
  return [startJobTool(jobs, rootOf, policy), jobStatusTool(jobs), jobOutputTool(jobs), killJobTool(jobs)];
}
