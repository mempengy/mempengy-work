import { AuthenticationError } from '../errors.js';
import type { AuthCallbackRequest, AuthResult, Authenticator, AuthField } from '../authenticator.js';
import type { Json } from '../json.js';

/** What an author supplies so the kit can drive their module. Everything is optional; a missing fixture skips its checks. */
export interface AuthenticatorFixtures {
  /** Credentials flows: a sign-in that must succeed. */
  validCredentials?: Record<string, string>;
  /** Credentials flows: a real account with the wrong password. */
  wrongPassword?: Record<string, string>;
  /** Credentials flows: an account that does not exist. Must fail exactly like `wrongPassword`. */
  unknownUser?: Record<string, string>;
  /** Redirect flows: a callback the identity provider would send back, with the state `begin` returned for it. */
  validCallback?: { request: AuthCallbackRequest; state: Json };
  /** Redirect flows: a callback whose signature, state or nonce was altered. Must fail as `invalid`. */
  tamperedCallback?: { request: AuthCallbackRequest; state: Json };
  /** Redirect flows: a callback whose proof is too old. Must fail as `expired`. */
  expiredCallback?: { request: AuthCallbackRequest; state: Json };
  /** Redirect flows: a callback for another audience or issuer. Must fail as `invalid`. */
  wrongAudienceCallback?: { request: AuthCallbackRequest; state: Json };
}

function isJson(value: unknown): boolean {
  try {
    return JSON.stringify(value) !== undefined;
  } catch {
    return false;
  }
}

function findOptionalFieldProblems(value: Partial<AuthResult>): string[] {
  const problems: string[] = [];
  if (value.groups !== undefined && (!Array.isArray(value.groups) || value.groups.some((group) => typeof group !== 'string'))) {
    problems.push('`groups` must be a list of strings');
  }

  if (value.sessionState !== undefined && !isJson(value.sessionState)) {
    problems.push('`sessionState` must be JSON');
  }

  if (value.expiresAt !== undefined && (typeof value.expiresAt !== 'number' || !Number.isFinite(value.expiresAt))) {
    problems.push('`expiresAt` must be a number');
  }

  return problems;
}

/** Returns the problems with a successful result; an empty list means well-formed. */
export function findAuthResultProblems(result: unknown): string[] {
  const value = result as Partial<AuthResult> | null | undefined;
  if (!value || typeof value !== 'object') {
    return ['The result is not an object'];
  }

  const problems: string[] = [];
  if (typeof value.subject !== 'string' || value.subject.trim() === '') {
    problems.push('`subject` must be a non-empty string');
  }

  if (!value.claims || typeof value.claims !== 'object' || Array.isArray(value.claims)) {
    problems.push('`claims` must be an object');
  }

  return [...problems, ...findOptionalFieldProblems(value)];
}

type Outcome = { isOk: true; value: unknown } | { isOk: false; error: unknown };

async function attempt(run: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { isOk: true, value: await run() };
  } catch (error) {
    return { isOk: false, error };
  }
}

/** Checks that an attempt failed as an `AuthenticationError` of an accepted kind. Returns a signature for comparing failures. */
function expectFailure(label: string, outcome: Outcome, kinds: readonly string[], problems: string[]): string | undefined {
  if (outcome.isOk) {
    problems.push(`${label}: sign-in succeeded but must fail`);

    return undefined;
  }

  if (!(outcome.error instanceof AuthenticationError)) {
    problems.push(`${label}: failed with a plain error, not an AuthenticationError`);

    return undefined;
  }

  if (!kinds.includes(outcome.error.kind)) {
    problems.push(`${label}: failed as "${outcome.error.kind}", expected ${kinds.map((kind) => `"${kind}"`).join(' or ')}`);
  }

  return `${outcome.error.kind}:${outcome.error.message}`;
}

function expectSuccess(label: string, outcome: Outcome, problems: string[]): void {
  if (!outcome.isOk) {
    problems.push(`${label}: sign-in failed`);

    return;
  }

  problems.push(...findAuthResultProblems(outcome.value).map((problem) => `${label}: ${problem}`));
}

/** An empty secret is the classic anonymous-bind bug: it must never sign anyone in. */
async function checkEmptyCredentials(
  verify: (credentials: Record<string, string>) => Promise<AuthResult>,
  fields: readonly AuthField[],
  template: Record<string, string>,
  problems: string[]
): Promise<void> {
  const secretNames = fields.filter((field) => field.secret).map((field) => field.name);
  const targets = secretNames.length ? secretNames : Object.keys(template).slice(-1);
  for (const name of targets) {
    for (const empty of ['', '   ']) {
      expectFailure(`empty ${name}`, await attempt(() => verify({ ...template, [name]: empty })), ['invalid', 'denied'], problems);
    }
  }

  const allEmpty = Object.fromEntries(Object.keys(template).map((name) => [name, '']));
  expectFailure('all fields empty', await attempt(() => verify(allEmpty)), ['invalid', 'denied'], problems);
}

async function checkCredentialsFlow(authenticator: Authenticator, fixtures: AuthenticatorFixtures, problems: string[]): Promise<void> {
  const verify = authenticator.verify;
  if (typeof verify !== 'function') {
    problems.push('A credentials authenticator needs `verify`');

    return;
  }

  const verifyCredentials = (credentials: Record<string, string>) => verify.call(authenticator, credentials);
  const fields = authenticator.fields ?? [];
  if (fields.length === 0 || fields.some((field) => !field.name || !field.label)) {
    problems.push('A credentials authenticator needs `fields`, each with a name and a label');
  }

  if (fixtures.validCredentials) {
    const credentials = fixtures.validCredentials;
    expectSuccess('validCredentials', await attempt(() => verifyCredentials(credentials)), problems);
  }

  const template = fixtures.validCredentials ?? fixtures.wrongPassword;
  if (template) {
    await checkEmptyCredentials(verifyCredentials, fields, template, problems);
  }

  const { wrongPassword, unknownUser } = fixtures;
  if (!wrongPassword) {
    return;
  }

  const wrong = expectFailure('wrongPassword', await attempt(() => verifyCredentials(wrongPassword)), ['invalid'], problems);
  if (unknownUser) {
    const unknown = expectFailure('unknownUser', await attempt(() => verifyCredentials(unknownUser)), ['invalid'], problems);
    if (wrong !== undefined && unknown !== undefined && wrong !== unknown) {
      problems.push('An unknown user and a wrong password must fail identically, or sign-in reveals which accounts exist');
    }
  }
}

async function checkRedirectStart(begin: NonNullable<Authenticator['begin']>, problems: string[]): Promise<void> {
  const started = await attempt(() => begin({}));
  if (!started.isOk) {
    problems.push('begin: failed');

    return;
  }

  const { redirectUrl, state } = started.value as { redirectUrl: string; state: unknown };
  try {
    const target = new URL(redirectUrl);
    const isLocal = target.hostname === 'localhost' || target.hostname === '127.0.0.1';
    if (target.protocol !== 'https:' && !isLocal) {
      problems.push('begin: `redirectUrl` should use https');
    }
  } catch {
    problems.push('begin: `redirectUrl` is not an absolute URL');
  }

  if (!isJson(state)) {
    problems.push('begin: `state` must be JSON');
  }
}

async function checkRedirectFlow(authenticator: Authenticator, fixtures: AuthenticatorFixtures, problems: string[]): Promise<void> {
  const { begin, complete } = authenticator;
  if (typeof begin !== 'function' || typeof complete !== 'function') {
    problems.push('A redirect authenticator needs `begin` and `complete`');

    return;
  }

  await checkRedirectStart(begin.bind(authenticator), problems);
  const finish = (fixture: { request: AuthCallbackRequest; state: Json }) => attempt(() => complete.call(authenticator, fixture.request, fixture.state));
  if (fixtures.validCallback) {
    expectSuccess('validCallback', await finish(fixtures.validCallback), problems);
  }

  const failing: [string, { request: AuthCallbackRequest; state: Json } | undefined, string[]][] = [
    ['tamperedCallback', fixtures.tamperedCallback, ['invalid']],
    ['wrongAudienceCallback', fixtures.wrongAudienceCallback, ['invalid']],
    ['expiredCallback', fixtures.expiredCallback, ['expired']]
  ];
  for (const [label, fixture, kinds] of failing) {
    if (fixture) {
      expectFailure(label, await finish(fixture), kinds, problems);
    }
  }
}

/**
 * Runs the contract checks every authenticator must pass: its shape, a well-formed success, failures that are typed,
 * an empty password that is refused, and the same error for an unknown user and a wrong password. Returns problems; empty means conformant.
 * Replay protection and the single-use `state` belong to the server, so they are not checked here.
 */
export async function checkAuthenticatorConformance(authenticator: Authenticator, fixtures: AuthenticatorFixtures = {}): Promise<string[]> {
  if (!authenticator || typeof authenticator !== 'object') {
    return ['The module did not return an authenticator'];
  }

  const problems: string[] = [];
  if (authenticator.apiVersion !== 1) {
    problems.push('`apiVersion` must be 1');
  }

  if (authenticator.kind === 'credentials') {
    await checkCredentialsFlow(authenticator, fixtures, problems);
  } else if (authenticator.kind === 'redirect') {
    await checkRedirectFlow(authenticator, fixtures, problems);
  } else {
    return [...problems, '`kind` must be "credentials" or "redirect"'];
  }

  if (authenticator.metadata) {
    const metadata = authenticator.metadata();
    if (!metadata || typeof metadata.contentType !== 'string' || typeof metadata.body !== 'string') {
      problems.push('metadata must return a content type and a string body');
    }
  }

  return problems;
}
