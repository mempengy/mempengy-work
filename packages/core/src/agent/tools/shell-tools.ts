import type { ToolConfig } from './tool-helpers';
import { tool } from 'langchain';
import { z } from 'zod';
import type { NetworkApprovals } from '../network-approvals';
import { withPipefail } from '../../sandbox/pipefail';
import { scrubbedEnv, type BlockedHint, type ExecResult, type SandboxSettings } from '../../sandbox';
import type { WorkspaceExec } from '../../workspace';
import { shapeShellOutput } from '../../sandbox/local';
import { writableFoldersOf } from '../roots';

export const BASH_MAX_CHARS = 30_000;

/** What the end of a command says. 141 is a command cut off by `head` or similar closing the pipe: usually not a failure. */
export function exitNote(code: number): string {
  if (code === 0) {
    return `\n[Command succeeded with exit code 0]`;
  }

  if (code === 141) {
    return `\n[Command ended with exit code 141: a command in the pipeline was cut off because the one after it (such as head) stopped reading. That is usually fine; check the output.]`;
  }

  return `\n[Command failed with exit code ${code}]`;
}

export interface ShellCommandArgs {
  command: string;
  network?: boolean;
  unsandboxed?: boolean;
  timeout_sec?: number;
}

export interface ShellOutcome {
  exitCode: number | null;
  truncated: boolean;
  cancelled: boolean;
  executed: boolean;
  unsandboxed: boolean;
  blockedHint?: BlockedHint;
}

/** Gives a command network access without asking when the user allowed it for its chat (`isAllowed`). */
export function withChatNetwork<TArgs extends ShellCommandArgs>(isAllowed: boolean, sandbox: SandboxSettings, args: TArgs): TArgs {
  return sandbox.enabled && !sandbox.network && !args.unsandboxed && isAllowed ? { ...args, network: true } : args;
}

export function blockedHintMessage(hint: BlockedHint | undefined, explained = false): string {
  if (hint === 'listen') {
    return '\n[Blocked by sandbox: this command may not accept connections. To run a server, start it with the bash_start tool and listen: true (the user may be asked to approve it).]';
  }

  if (hint === 'network') {
    return '\n[Blocked by sandbox: network access is disabled. If this command needs network access, retry with network: true (the user may be asked to approve it).]';
  }

  // The output also holds recognized errors (compile or test failures): the words "Operation not permitted" may be unrelated noise, so do not tell the model the sandbox is the cause.
  if (hint === 'filesystem' && explained) {
    return '\n[Some output said "Operation not permitted". If the failures above do not explain the result, the sandbox may have blocked something; retry with unsandboxed: true only then (the user may be asked to approve it).]';
  }

  if (hint === 'filesystem') {
    return '\n[Blocked by sandbox: access outside the workspace or to protected files is not permitted. Work inside the workspace, or retry with unsandboxed: true (the user may be asked to approve it).]';
  }

  if (hint === 'sandbox') {
    return '\n[Sandbox error: check sandbox settings or retry with unsandboxed: true (the user may be asked to approve it).]';
  }

  return '';
}

/** The longest a single `bash` call may run. Longer work belongs in `bash_start`. */
export const MAX_TIMEOUT_SEC = 600;

export interface ShellToolDeps {
  networkApprovals: Pick<NetworkApprovals, 'isAllowed'>;
  /** Where commands run. */
  exec: WorkspaceExec;
  getSandboxSettings: (threadId?: string) => SandboxSettings;
  rootOf: (threadId: string) => Promise<string | null> | string | null;
}

const shellFailure = (message: string): [string, { shellOutcome: ShellOutcome }] => [
  message,
  { shellOutcome: { exitCode: null, truncated: false, cancelled: false, executed: false, unsandboxed: false } }
];

function shellResponse(result: ExecResult, config: ToolConfig, unsandboxed: boolean): [string, { shellOutcome: ShellOutcome }] {
  const shaped = shapeShellOutput(result.output, BASH_MAX_CHARS);
  const parts = [shaped.text];
  if (result.exitCode !== null) {
    parts.push(exitNote(result.exitCode));
  }

  if (result.truncated || shaped.truncated) {
    parts.push('\n[Output was truncated: showing head and tail]');
  }

  parts.push(blockedHintMessage(result.blockedHint));

  return [
    parts.join(''),
    {
      shellOutcome: {
        exitCode: result.exitCode,
        truncated: result.truncated || shaped.truncated,
        cancelled: config.signal?.aborted ?? false,
        executed: true,
        unsandboxed,
        ...(result.blockedHint ? { blockedHint: result.blockedHint } : {})
      }
    }
  ];
}

async function runShell(deps: ShellToolDeps, input: ShellCommandArgs, config: ToolConfig): Promise<[string, { shellOutcome: ShellOutcome }]> {
  const threadId = config?.configurable?.thread_id;
  const cwd = config?.configurable?.workspace ?? (threadId ? await deps.rootOf(String(threadId)) : null);
  if (!cwd) {
    return shellFailure('Error: This chat has no working folder.');
  }

  if (!input.command || typeof input.command !== 'string') {
    return shellFailure('Error: Command must be a non-empty string.');
  }

  const chatId = threadId ? String(threadId) : undefined;
  const sandbox = deps.getSandboxSettings(chatId);
  const args = withChatNetwork(deps.networkApprovals.isAllowed(chatId), sandbox, input);
  const result = await deps.exec.execute(
    {
      command: withPipefail(args.command),
      cwd,
      env: scrubbedEnv(),
      timeoutSec: Math.min(Math.max(Math.round(input.timeout_sec ?? 60), 1), MAX_TIMEOUT_SEC),
      signal: config.signal
    },
    cwd,
    sandbox,
    { network: args.network, unsandboxed: args.unsandboxed, folders: writableFoldersOf(config) }
  );

  return shellResponse(result, config, !!args.unsandboxed || !result.sandboxed);
}

/**
 * Custom `execute` tool replacing deepagents's built-in unsandboxed LocalShellBackend execute tool.
 * Runs inside the configured SandboxProvider with optional per-command escalation flags.
 */
export function shellTools(deps: ShellToolDeps) {
  return [
    tool((input: ShellCommandArgs, config: ToolConfig) => runShell(deps, input, config), {
      name: 'bash',
      responseFormat: 'content_and_artifact',
      description:
        "Run a shell command in the workspace folder. Commands run in a sandbox with writes limited to the workspace and network access disabled by default. Set network: true only when a command genuinely needs network access. Set unsandboxed: true only if a command cannot work inside the sandbox. The user may be asked to approve either. A pipeline fails if any command in it fails. File tools take paths rooted at the project folder (such as /src/App.java); here, use relative paths from the project folder. For long-running commands or servers use bash_start instead. For git against a private repository, call credential_access first: the user's saved credential is added to the request outside the command, so never put a token in a URL.",
      schema: z.object({
        command: z.string().describe('The shell command to execute'),
        network: z
          .boolean()
          .optional()
          .describe('Request network access for this single command (default false). The user may be asked to approve it when network is disabled.'),
        timeout_sec: z
          .number()
          .optional()
          .describe(
            `How long to let the command run before it is stopped (default 60, at most ${MAX_TIMEOUT_SEC}). Raise it for a build or a test run that takes a few minutes; for anything longer or endless use bash_start.`
          ),
        unsandboxed: z
          .boolean()
          .optional()
          .describe(
            'Request running outside the sandbox for this single command (default false). The user may be asked to approve it when the sandbox is enabled.'
          )
      })
    })
  ];
}
