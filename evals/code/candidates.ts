import type { ModelProfile, ProfileSettings } from '../../src/main/agent/profiles';

/** A named, evaluation-only change to one profile setting. Experimental candidates are registered here, never in app profiles. */
export interface EvalCandidate {
  id: string;
  settings: Partial<ProfileSettings>;
}

/** No experimental profile candidates are enabled until a later card provides evidence for one. */
export const CANDIDATES: readonly EvalCandidate[] = [];

export type EvalArm = 'control' | 'candidate';

export interface PairedEvalCase<Model, Task> {
  model: Model;
  task: Task;
  rep: number;
  arm: EvalArm;
}

export function candidateById(id: string, candidates: readonly EvalCandidate[] = CANDIDATES): EvalCandidate | undefined {
  return candidates.find((candidate) => candidate.id === id);
}

/** Validates candidate selection before the CLI resolves models or constructs a provider. */
export function selectCandidate(
  id: string | undefined,
  profileIds: readonly string[],
  candidates: readonly EvalCandidate[] = CANDIDATES
): EvalCandidate | undefined {
  if (!id) {
    return undefined;
  }

  if (profileIds.length) {
    throw new Error('--candidate cannot be combined with explicit --profile comparisons.');
  }

  const found = candidateById(id, candidates);
  if (!found) {
    throw new Error(`No such eval candidate "${id}". Known: ${candidates.map((candidate) => candidate.id).join(', ') || '(none)'}`);
  }

  return found;
}

/** Clone a normally selected profile and merge just the candidate's setting override. */
export function applyCandidate(profile: ModelProfile, candidate: EvalCandidate): ModelProfile {
  const loop = profile.settings.loop || candidate.settings.loop ? { ...profile.settings.loop, ...candidate.settings.loop } : undefined;

  return {
    ...profile,
    settings: {
      ...profile.settings,
      ...candidate.settings,
      ...(loop ? { loop } : {})
    }
  };
}

/** Fresh control and candidate fixtures for each tuple, with arm order alternating by repetition. */
export function pairedCases<Model, Task>(models: readonly Model[], tasks: readonly Task[], reps: readonly number[]): PairedEvalCase<Model, Task>[] {
  return models.flatMap((model) =>
    tasks.flatMap((task) =>
      reps.flatMap((rep) => {
        const arms: EvalArm[] = rep % 2 === 0 ? ['control', 'candidate'] : ['candidate', 'control'];

        return arms.map((arm) => ({ model, task, rep, arm }));
      })
    )
  );
}
