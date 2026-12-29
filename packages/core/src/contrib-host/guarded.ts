// Calls into a feature that must not stop the app when the feature throws.
import type { RunHooks, RunOverrides } from '../run-hooks';
import type { FeatureContext, FeatureHooks } from './types';

/** A feature that throws is logged and skipped: it must not stop a run, a chat's deletion or the app's start. */
export function guarded<Result>(id: string, what: string, run: () => Result, otherwise: Result): Result {
  try {
    return run();
  } catch (e) {
    console.warn(`[contrib] ${id}: ${what} failed:`, e);

    return otherwise;
  }
}

export async function guardedAsync<Result>(id: string, what: string, run: () => Result | Promise<Result>): Promise<Result | undefined> {
  try {
    return await run();
  } catch (error) {
    console.warn(`[contrib] ${id}: ${what} failed:`, error);

    return undefined;
  }
}

/** Only what a feature may change, even if it returns more. */
const allowed = (overrides: RunOverrides | undefined): RunOverrides | undefined =>
  overrides && { model: overrides.model, promptExtra: overrides.promptExtra, permissionCap: overrides.permissionCap };

export function guardedHooks(id: string, hooks: FeatureHooks, enter: FeatureContext['runForChat']): RunHooks {
  return {
    options: (threadId) => guarded(id, 'options', () => enter(threadId, () => allowed(hooks.options?.(threadId))), undefined),
    notes: (threadId) => guarded(id, 'notes', () => enter(threadId, () => hooks.notes?.(threadId) ?? []), []),
    inbox: (threadId) => guarded(id, 'inbox', () => enter(threadId, () => hooks.inbox?.(threadId) ?? []), []),
    onEvent: (threadId, event) => guarded(id, 'onEvent', () => enter(threadId, () => hooks.onEvent?.(threadId, event)), undefined),
    onTurnEnd: (threadId, outcome) => guarded(id, 'onTurnEnd', () => enter(threadId, () => hooks.onTurnEnd?.(threadId, outcome)), undefined)
  };
}
