import { createMiddleware, ToolMessage } from 'langchain';
import { describeDiagnostics, diagnosticsPlan, jsonSyntaxCheck } from '../diagnostics';
import { scrubbedEnv, type ExecResult, type SandboxSettings } from '../sandbox';
import { editedPath } from '../../shared/policy';
import { inWorkspace, relativeTo } from './workspace-path';
import { foldersOf, rootFor } from './roots';

const TIMEOUT_SEC = 25;
/** A project whose check takes longer than this is left alone for the rest of the session: it would slow every edit. */
const SLOW_MS = 15_000;

export interface DiagnosticsDeps {
  sandboxManager: {
    execute(
      req: { command: string; cwd: string; env: Record<string, string>; timeoutSec?: number },
      workspace: string,
      settings: SandboxSettings,
      call?: object
    ): Promise<ExecResult>;
  };
  getSandboxSettings: (threadId?: string) => SandboxSettings;
  /** Whether this chat may run project commands without asking, so a check never runs behind the user's back. */
  allowed: (threadId: string | undefined) => boolean;
}

const textOf = (content: unknown): string => {
  if (typeof content === 'string') {
    return content;
  }

  return Array.isArray(content) ? content.map((part) => (typeof part === 'string' ? part : ((part as { text?: string })?.text ?? ''))).join('') : '';
};

type RunFolders = { workspace: string; folders?: string[]; readOnlyFolders?: boolean; thread_id?: unknown };

function checkRunner(deps: DiagnosticsDeps, slow: Set<string>) {
  const inFlight = new Map<string, Promise<ExecResult>>();

  /** Runs the planned check in the folder, or joins the one already running there. */
  return (command: string, workspace: string, settings: SandboxSettings, folders: string[]) => {
    const key = `${workspace}\0${command}`;
    const running = inFlight.get(key);
    if (running) {
      return running;
    }

    const started = Date.now();
    const run: Promise<ExecResult> = deps.sandboxManager
      .execute({ command, cwd: workspace, env: scrubbedEnv(), timeoutSec: TIMEOUT_SEC }, workspace, settings, { folders })
      .then((result) => {
        if (Date.now() - started > SLOW_MS || result.exitCode === null) {
          slow.add(workspace);
        }

        return result;
      })
      .finally(() => {
        if (inFlight.get(key) === run) {
          inFlight.delete(key);
        }
      });
    inFlight.set(key, run);

    return run;
  };
}

/**
 * After a successful edit of a source file, runs the project's type check (or a syntax check) in the sandbox and appends the edited
 * file's problems to the tool result, so the agent sees a mistake in the same step instead of after a long run of checks.
 */
export function diagnosticsMiddleware(deps: DiagnosticsDeps) {
  const slow = new Set<string>();
  const runCheck = checkRunner(deps, slow);

  /** What is wrong with the edited file, or null when nothing can or should be said. */
  const diagnose = async (given: string, cfg: RunFolders): Promise<string | null> => {
    // The check runs in whichever folder holds the edited file.
    const at = rootFor(cfg.workspace, foldersOf({ configurable: cfg }), given);
    const workspace = at.root;
    if (slow.has(workspace) || !deps.allowed(cfg.thread_id ? String(cfg.thread_id) : undefined)) {
      return null;
    }

    const settings = deps.getSandboxSettings(cfg.thread_id ? String(cfg.thread_id) : undefined);
    if (!settings.enabled) {
      return null;
    }

    const abs = inWorkspace(workspace, at.path);
    const rel = relativeTo(workspace, abs);
    const plan = diagnosticsPlan(workspace, rel);
    if (!plan) {
      return jsonSyntaxCheck(abs, rel);
    }

    const result = await runCheck(plan.command, workspace, settings, cfg.readOnlyFolders ? [] : [...(cfg.folders ?? [])]);

    return describeDiagnostics(plan, result.output, rel);
  };

  return createMiddleware({
    name: 'diagnostics',
    wrapToolCall: async (request, handler) => {
      const result = await handler(request);
      try {
        const given = editedPath(request.toolCall.name, request.toolCall.args);
        if (!given || !(result instanceof ToolMessage) || result.status === 'error') {
          return result;
        }

        const content = textOf(result.content);
        const cfg = (request.runtime as { configurable?: Partial<RunFolders> } | undefined)?.configurable;
        if (/^Error/i.test(content) || !cfg?.workspace) {
          return result;
        }

        const note = await diagnose(given, { ...cfg, workspace: cfg.workspace });

        return note
          ? new ToolMessage({ content: `${content}\n\n${note}`, tool_call_id: result.tool_call_id, name: result.name, status: result.status })
          : result;
      } catch {
        return result; // diagnostics are a courtesy: never fail an edit because of them
      }
    }
  });
}
