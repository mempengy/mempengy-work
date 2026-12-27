import { tool } from 'langchain';
import { z } from 'zod';
import { checkDetectionSource, detectChecks } from '../../checks/detect';
import { formatChecks, runChecks, type CheckReport, type CheckRunnerDeps } from '../../checks/run';
import { CHANGED_FILES_COMMAND, narrowTestCheck, parseChangedFiles, type Check } from '../../checks/related';
import { scrubbedEnv } from '../../sandbox';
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

const TEST_CHECK = /^tests?$/i;

/** A narrowed check has an id of its own, so its result never stands in for the whole check's. */
type Selected = { check: Check; index: number; isNarrowed?: boolean };

/** The checks with the test check narrowed to the files changed since the last commit, and what was done to it, in words. */
async function narrowedToChanges(
  deps: CheckToolDeps,
  selected: Selected[],
  cwd: string,
  config: ToolConfig
): Promise<{ selected: Selected[]; notes: string[] }> {
  if (!selected.some(({ check }) => TEST_CHECK.test(check.name))) {
    return { selected, notes: [] };
  }

  const threadId = config?.configurable?.thread_id ? String(config.configurable.thread_id) : undefined;
  const listed = await deps.sandboxManager.execute(
    { command: CHANGED_FILES_COMMAND, cwd, env: scrubbedEnv(), timeoutSec: 20, signal: config.signal },
    cwd,
    deps.getSandboxSettings(threadId),
    { folders: writableFoldersOf(config) }
  );
  const files = parseChangedFiles(listed.output ?? '');
  const notes: string[] = [];
  const kept = selected.flatMap((entry) => {
    if (!TEST_CHECK.test(entry.check.name)) {
      return [entry];
    }

    const narrowed = narrowTestCheck(entry.check, files);
    if (narrowed.kind === 'skip') {
      notes.push(`${entry.check.name} skipped (${narrowed.note})`);

      return [];
    }

    notes.push(narrowed.kind === 'command' ? `${entry.check.name} narrowed to ${narrowed.note}` : `${entry.check.name} ran whole (${narrowed.note})`);

    return [narrowed.kind === 'command' ? { ...entry, check: { ...entry.check, command: narrowed.command }, isNarrowed: true } : entry];
  });

  return { selected: kept, notes };
}

/** The checks to run, narrowed when the call asked for a changed-files run, and the note that says what that did. */
async function checksToRun(
  deps: CheckToolDeps,
  { chosen, cwd, isChangedRun, config }: { chosen: Selected[]; cwd: string; isChangedRun: boolean; config: ToolConfig }
): Promise<{ selected: Selected[]; changedNote: string }> {
  if (!isChangedRun || !chosen.length) {
    return { selected: chosen, changedNote: '' };
  }

  const { selected, notes } = await narrowedToChanges(deps, chosen, cwd, config);
  const what = notes.length ? `: ${notes.join('; ')}` : '';

  return { selected, changedNote: `Changed-files run, not a full verification${what}. Run run_checks without changed before reporting the work done.\n\n` };
}

/** The ids the checks' results are kept under; a narrowed check's differs from the whole one's. */
const idsOf = (source: string, selected: Selected[]) => selected.map(({ index, isNarrowed }) => `${source}:${index}${isNarrowed ? ':changed' : ''}`);

/** The names asked for that no check has. */
const unmatchedNames = (only: string[] | undefined, all: Check[]) =>
  only?.filter((name) => !all.some((check) => check.name.toLowerCase() === name.toLowerCase())) ?? [];

/** `run_checks`: runs the project's own type check, lint and tests in the sandbox and reports what failed. */
export function checkTools(deps: CheckToolDeps) {
  return [
    tool(
      async (input: { only?: string[]; folder?: string; changed?: boolean }, cfg: ToolConfig): Promise<[string, { checkReport: CheckReport }]> => {
        const target = await checkTarget(deps, cfg, input.folder);
        if ('error' in target) {
          return [target.error, { checkReport: { root: '', scope: input.only ? 'subset' : 'all', unmatched: [], rows: [] } }];
        }

        const { cwd } = target;
        const all = detectChecks(cwd);
        if (!all.length) {
          const text =
            'No checks found. The project has no test, lint or typecheck script that I recognize. Run the right command with bash, or list them in .pengy/checks.json as {"checks":[{"name":"test","command":"..."}]}.';

          return [text, { checkReport: { root: cwd, scope: input.only ? 'subset' : 'all', unmatched: input.only ?? [], rows: [] } }];
        }

        const wanted = input.only?.map((name) => name.toLowerCase());
        const chosen: Selected[] = all.map((check, index) => ({ check, index })).filter(({ check }) => !wanted || wanted.includes(check.name.toLowerCase()));
        const { selected, changedNote } = await checksToRun(deps, { chosen, cwd, isChangedRun: !!input.changed, config: cfg });
        const checks = selected.map(({ check }) => check);
        const unmatched = unmatchedNames(input.only, all);
        if (!checks.length) {
          const text = chosen.length
            ? `${changedNote}Nothing left to run.`
            : `No check named ${input.only?.join(', ')}. Available: ${all.map((check) => check.name).join(', ')}.`;

          return [text, { checkReport: { root: cwd, scope: 'subset', unmatched, rows: [] } }];
        }

        const ran = await runChecks(deps, checks, {
          cwd,
          folders: writableFoldersOf(cfg),
          skipsTests: !wanted,
          threadId: cfg?.configurable?.thread_id ? String(cfg.configurable.thread_id) : undefined,
          signal: cfg.signal,
          source: checkDetectionSource(cwd),
          ids: idsOf(checkDetectionSource(cwd), selected),
          scope: changedNote || wanted ? 'subset' : 'all',
          unmatched
        });

        return [`${changedNote}${formatChecks(ran)}`, { checkReport: ran.report }];
      },
      {
        name: 'run_checks',
        responseFormat: 'content_and_artifact',
        description:
          'Run the project\'s checks (type check, lint, tests) in the sandbox and report which pass and what failed. Checks are detected from package.json, pyproject.toml, Cargo.toml, go.mod, pom.xml or Gradle files, or listed in .pengy/checks.json. Run this after changing code, and fix failures before saying the work is done. Use only to run a subset, e.g. ["test"]. Network is off; use bash if a test needs it.',
        schema: z.object({
          only: z.array(z.string()).optional().describe('Names of the checks to run, e.g. ["typecheck", "test"]. Omit to run all.'),
          folder: z.string().optional().describe('An added folder of the project to check, as its absolute path. Omit for the main folder.'),
          changed: z
            .boolean()
            .optional()
            .describe(
              'Quick run while fixing: the test check runs only the tests related to the files changed since the last commit (vitest, jest, node --test, mocha, pytest, go test); other checks run as usual. Does not count as verifying the change.'
            )
        })
      }
    )
  ];
}
