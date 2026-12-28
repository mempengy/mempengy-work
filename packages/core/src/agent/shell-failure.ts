/**
 * Whether a finished command should show as a failure in the chat. The tool hands its result to the model as text, so even a failure
 * arrives as a normal reply; what says it failed is the outcome the tool attaches: it did not run (a missing folder, no computer), or it
 * ended with a failing exit code. 141 (cut off because `head` or similar stopped reading) is usually not a failure, and a command the
 * person stopped has no exit code, so neither counts.
 */
export function isShellFailure(artifact: unknown): boolean {
  const outcome = (artifact as { shellOutcome?: { executed?: unknown; exitCode?: unknown; cancelled?: unknown } } | undefined)?.shellOutcome;
  if (!outcome || outcome.cancelled === true) {
    return false;
  }

  if (outcome.executed === false) {
    return true;
  }

  return typeof outcome.exitCode === 'number' && outcome.exitCode !== 0 && outcome.exitCode !== 141;
}

/** Whether a finished tool shows as failed: it said so, or it is a command that failed. */
export const showsAsFailed = (status: unknown, artifact: unknown): boolean => status === 'error' || isShellFailure(artifact);
