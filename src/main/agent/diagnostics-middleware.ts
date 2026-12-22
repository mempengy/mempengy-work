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
  getSandboxSettings: () => SandboxSettings;
  /** Whether this chat may run project commands without asking, so a check never runs behind the user's back. */
  allowed: (threadId: string | undefined) => boolean;
}

const textOf = (c: unknown): string =>
  typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : ((p as { text?: string })?.text ?? ''))).join('') : '';

/**
 * After a successful edit of a source file, runs the project's type check (or a syntax check) in the sandbox and appends the edited
 * file's problems to the tool result, so the agent sees a mistake in the same step instead of after a long run of checks.
 */
export function diagnosticsMiddleware(deps: DiagnosticsDeps) {
  const slow = new Set<string>();
  const inFlight = new Map<string, Promise<ExecResult>>();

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
        if (/^Error/i.test(content)) {
          return result;
        }

        const cfg = (
          request.runtime as { configurable?: { workspace?: string; folders?: string[]; readOnlyFolders?: boolean; thread_id?: unknown } } | undefined
        )?.configurable;
        if (!cfg?.workspace) {
          return result;
        }

        // The check runs in whichever folder holds the edited file.
        const at = rootFor(cfg.workspace, foldersOf({ configurable: cfg }), given);
        const workspace = at.root;
        if (slow.has(workspace) || !deps.allowed(cfg?.thread_id ? String(cfg.thread_id) : undefined)) {
          return result;
        }

        const settings = deps.getSandboxSettings();
        if (!settings.enabled) {
          return result;
        }

        const abs = inWorkspace(workspace, at.path);
        const rel = relativeTo(workspace, abs);
        const plan = diagnosticsPlan(workspace, rel);
        let note: string | null = null;
        if (plan) {
          const key = `${workspace}\0${plan.command}`;
          let run = inFlight.get(key);
          if (!run) {
            const started = Date.now();
            run = deps.sandboxManager
              .execute({ command: plan.command, cwd: workspace, env: scrubbedEnv(), timeoutSec: TIMEOUT_SEC }, workspace, settings, {
                folders: cfg.readOnlyFolders ? [] : [...(cfg.folders ?? [])]
              })
              .then((res) => {
                if (Date.now() - started > SLOW_MS || res.exitCode === null) {
                  slow.add(workspace);
                }

                return res;
              })
              .finally(() => {
                if (inFlight.get(key) === run) {
                  inFlight.delete(key);
                }
              });
            inFlight.set(key, run);
          }

          const r = await run;
          note = describeDiagnostics(plan, r.output, rel);
        } else {
          note = jsonSyntaxCheck(abs, rel);
        }

        if (!note) {
          return result;
        }

        return new ToolMessage({ content: `${content}\n\n${note}`, tool_call_id: result.tool_call_id, name: result.name, status: result.status });
      } catch {
        return result; // diagnostics are a courtesy: never fail an edit because of them
      }
    }
  });
}
