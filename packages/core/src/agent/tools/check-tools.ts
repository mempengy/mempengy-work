import { tool } from 'langchain';
import { z } from 'zod';
import { localContext } from '../../workspace';
import { formatChecks, runChecks, type CheckReport, type CheckRunnerDeps } from '../../checks/run';
import { foldersOf, rootFor, writableFoldersOf } from '../roots';
import type { ToolConfig } from './tool-helpers';

export interface CheckToolDeps extends CheckRunnerDeps {
  rootOf: (threadId: string) => Promise<string | null> | string | null;
}

/** The folder to check: the chat's own, or the added one that was named. */
async function checkTarget(deps: CheckToolDeps, cfg: ToolConfig, folder: string | undefined): Promise<{ cwd: string } | { error: string }> {
  const threadId = cfg?.configurable?.thread_id;
  const main = cfg?.configurable?.workspace ?? (threadId ? await deps.rootOf(String(threadId)) : null);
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
  const context = deps.context ?? localContext;

  return [
    tool(
      async (input: { only?: string[]; folder?: string }, cfg: ToolConfig): Promise<[string, { checkReport: CheckReport }]> => {
        const target = await checkTarget(deps, cfg, input.folder);
        if ('error' in target) {
          return [target.error, { checkReport: { root: '', scope: input.only ? 'subset' : 'all', unmatched: [], rows: [] } }];
        }

        const { cwd } = target;
        const { source, checks: all } = await context.checks(cwd);
        if (!all.length) {
          const text =
            'No checks found. The project has no test, lint or typecheck script that I recognize. Run the right command with bash, or list them in .pengy/checks.json as {"checks":[{"name":"test","command":"..."}]}.';

          return [text, { checkReport: { root: cwd, scope: input.only ? 'subset' : 'all', unmatched: input.only ?? [], rows: [] } }];
        }

        const wanted = input.only?.map((name) => name.toLowerCase());
        const selected = all.map((check, index) => ({ check, index })).filter(({ check }) => !wanted || wanted.includes(check.name.toLowerCase()));
        const checks = selected.map(({ check }) => check);
        const unmatched = input.only?.filter((name) => !all.some((check) => check.name.toLowerCase() === name.toLowerCase())) ?? [];
        if (!checks.length) {
          const text = `No check named ${input.only?.join(', ')}. Available: ${all.map((check) => check.name).join(', ')}.`;

          return [text, { checkReport: { root: cwd, scope: 'subset', unmatched, rows: [] } }];
        }

        const ran = await runChecks(deps, checks, {
          cwd,
          folders: writableFoldersOf(cfg),
          skipsTests: !wanted,
          threadId: cfg?.configurable?.thread_id ? String(cfg.configurable.thread_id) : undefined,
          signal: cfg.signal,
          source,
          ids: selected.map(({ index }) => `${source}:${index}`),
          scope: wanted ? 'subset' : 'all',
          unmatched
        });

        return [formatChecks(ran), { checkReport: ran.report }];
      },
      {
        name: 'run_checks',
        responseFormat: 'content_and_artifact',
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
