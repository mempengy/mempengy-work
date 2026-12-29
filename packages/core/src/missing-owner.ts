// What becomes of work that no user is behind. See `ownership.ts` for how work gets its user.

/** What work with no user does. 'single-user' (Desktop, CLI, unit tests): it is `local`'s. 'log': as that, with one warning per place. 'refuse': it throws. */
export type MissingOwnerPolicy = 'single-user' | 'log' | 'refuse';

// oxlint-disable-next-line user-scopes/no-module-state -- the program's policy, set once at start-up.
let missingOwnerPolicy: MissingOwnerPolicy = 'single-user';
/** The places already warned about. */
// oxlint-disable-next-line user-scopes/no-module-state -- places in the code already warned about, no user's data.
const warnedPlaces = new Set<string>();

/** Set by the program that starts the app, in code: nothing a person can set from outside, such as an environment variable, changes it. */
export function setMissingOwnerPolicy(policy: MissingOwnerPolicy): void {
  missingOwnerPolicy = policy;
  warnedPlaces.clear();
}

/** The first stack frame that is the app's own code and neither this file nor `ownership.ts`: a file, a line and a function name, nothing of the user's data. */
function findCallSite(): string {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 40;
  const frames = new Error().stack?.split('\n').slice(1) ?? [];
  Error.stackTraceLimit = limit;
  const isOwnCode = (frame: string) => !/[\\/](?:missing-owner|ownership)\.[tj]s:|[\\/]node_modules[\\/]|node:/.test(frame);

  return frames.find(isOwnCode)?.trim() ?? 'an unknown place';
}

/** Told of work that named no user: refuses it, warns of it or lets it be, as the policy says. */
export function reportMissingOwner(): void {
  if (missingOwnerPolicy === 'refuse') {
    throw new Error(
      'No user is behind this work. Enter one with runAsOwner, or ask for every user explicitly with runUnscoped (work that did has no single owner to name).'
    );
  }

  if (missingOwnerPolicy === 'log') {
    const place = findCallSite();
    if (!warnedPlaces.has(place)) {
      warnedPlaces.add(place);
      console.warn(`[owner] Work with no user behind it was taken as the local user's ${place}`);
    }
  }
}
