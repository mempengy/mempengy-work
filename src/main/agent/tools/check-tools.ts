import { tool } from 'langchain';
import { z } from 'zod';
import { detectChecks } from '../../checks/detect';
import { formatChecks, runChecks, type CheckRunnerDeps } from '../../checks/run';
import { foldersOf, rootFor, writableFoldersOf } from '../roots';
import type { ToolConfig } from './tool-helpers';

export interface CheckToolDeps extends CheckRunnerDeps {
  rootOf: (threadId: string) => string | null;
}

/** The folder to check: the chat's own, or the added one that was named. */
function checkTarget(deps: CheckToolDeps, cfg: ToolConfig, folder: string | undefined): { cwd: string } | { error: string } {
  const threadId = cfg?.configurable?.thread_id;
  const main = cfg?.configurable?.workspace ?? (threadId ? deps.rootOf(String(threadId)) : null);
  if (!main) {
    return { error: 'Error: This chat has no working folder.' };
  }

  const at = rootFor(main, foldersOf(cfg), folder);
  if (folder && !at.added && folder !== main) {
    return { error: `Error: ${folder} is not one of the project's folders.` };
  }

  return { cwd: at.root };
}

/** `run_checks`: runs the project's own type check, lint and tests in the sandbox and reports what failed. */
export function checkTools(deps: CheckToolDeps) {
  return [
    tool(
      async (input: { only?: string[]; folder?: string }, cfg: ToolConfig): Promise<string> => {
        const target = checkTarget(deps, cfg, input.folder);
        if ('error' in target) {
          return target.error;
        }

        const { cwd } = target;
        const all = detectChecks(cwd);
        if (!all.length) {
          return 'No checks found. The project has no test, lint or typecheck script that I recognize. Run the right command with bash, or list them in .pengy/checks.json as {"checks":[{"name":"test","command":"..."}]}.';
        }

        const wanted = input.only?.map((name) => name.toLowerCase());
        const checks = wanted ? all.filter((check) => wanted.includes(check.name.toLowerCase())) : all;
        if (!checks.length) {
          return `No check named ${input.only?.join(', ')}. Available: ${all.map((check) => check.name).join(', ')}.`;
        }

        const ran = await runChecks(deps, checks, {
          cwd,
          folders: writableFoldersOf(cfg),
          skipsTests: !wanted,
          threadId: cfg?.configurable?.thread_id ? String(cfg.configurable.thread_id) : undefined
        });

        return formatChecks(ran);
      },
      {
        name: 'run_checks',
        description:
          'Run the project\'s checks (type check, lint, tests) in the sandbox and report which pass and what failed. Checks are detected from package.json, pyproject.toml, Cargo.toml, go.mod, pom.xml or Gradle files, or listed in .pengy/checks.json. Run this after changing code, and fix failures before saying the work is done. Use only to run a subset, e.g. ["test"]. Network is off; use bash if a test needs it.',
        schema: z.object({
          only: z.array(z.string()).optional().describe('Names of the checks to run, e.g. ["typecheck", "test"]. Omit to run all.'),
          folder: z.string().optional().describe('An added folder of the project to check, as its absolute path. Omit for the main folder.')
        })
      }
    )
  ];
}
