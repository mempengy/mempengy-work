import { forbiddenModelHeaders, type ModelAuthorization, type ModelAuthorizationInput, type ModelAuthorizer } from '../model-authorizer.js';

/** Builds an input for `authorize` with sensible defaults. `signal` is always a fresh one. */
export function createModelAuthorizerInput(overrides: Partial<Omit<ModelAuthorizationInput, 'signal'>> = {}): ModelAuthorizationInput {
  return {
    user: { issuer: 'test', id: 'test:user', sessionGeneration: '1', claims: {}, ...overrides.user },
    provider: overrides.provider ?? { id: 'provider', name: 'Provider' },
    model: overrides.model ?? { id: 'model', upstreamModel: 'upstream', name: 'Model' },
    signal: new AbortController().signal
  };
}

/** Checks the shape of a decision, the same way the server does. Returns a list of problems; empty means valid. */
export function findModelAuthorizationProblems(result: unknown): string[] {
  const problems: string[] = [];
  const decision = result as Partial<ModelAuthorization> | null | undefined;
  if (!decision || typeof decision !== 'object') {
    return ['The decision is not an object'];
  }

  if (typeof decision.allowed !== 'boolean') {
    problems.push('`allowed` must be a boolean');
  }

  if (typeof decision.cacheTtlSeconds !== 'number' || !Number.isFinite(decision.cacheTtlSeconds) || decision.cacheTtlSeconds < 0) {
    problems.push('`cacheTtlSeconds` must be a finite number, zero or more');
  }

  if (decision.allowed === true) {
    const headers = (decision as { headers?: unknown }).headers;
    if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
      problems.push('An allowed decision needs a `headers` object');
    } else {
      for (const [name, value] of Object.entries(headers)) {
        if (typeof value !== 'string') {
          problems.push(`Header ${name} must be a string`);
        }

        if (forbiddenModelHeaders.has(name.toLowerCase())) {
          problems.push(`Header ${name} is controlled by the transport`);
        }
      }
    }
  }

  return problems;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !(value instanceof AbortSignal) && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) {
      deepFreeze(item);
    }
  }

  return value;
}

/**
 * Runs the contract checks every model authorizer must pass for the given inputs: a well-formed decision, no mutation of the input,
 * and no secrets in a denial. Returns problems; an empty list means conformant. Framework independent: assert on the result.
 */
export async function checkModelAuthorizerConformance(
  authorizer: ModelAuthorizer,
  inputs: Omit<ModelAuthorizationInput, 'signal'>[] = [createModelAuthorizerInput()]
): Promise<string[]> {
  const problems: string[] = [];
  if (typeof authorizer?.authorize !== 'function') {
    return ['The authorizer has no authorize function'];
  }

  for (const [index, source] of inputs.entries()) {
    const input = deepFreeze({ ...createModelAuthorizerInput(source), ...structuredClone(source), signal: new AbortController().signal });
    try {
      const decision = await authorizer.authorize(input);
      for (const problem of findModelAuthorizationProblems(decision)) {
        problems.push(`Input ${index}: ${problem}`);
      }

      if (decision && !decision.allowed && 'headers' in decision) {
        problems.push(`Input ${index}: a denial must not carry headers`);
      }
    } catch (error) {
      if (error instanceof TypeError && /read only|frozen|not extensible/i.test(error.message)) {
        problems.push(`Input ${index}: the authorizer mutated its input`);
      }
      // Any other error is a legitimate fail-closed outcome: the server treats a throw as a denial.
    }
  }

  return problems;
}
