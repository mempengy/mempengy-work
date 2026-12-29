// Which credential a request to a git host goes with. Nothing here but the rule, so that a container can use it too.

interface Matched {
  host: string;
  pathPrefix: string;
  needsSignIn?: boolean;
}

/** Whether a request path (`/acme/app.git/info/refs`) falls under a prefix from `normalizePathPrefix`. */
export function isUnderPrefix(requestPath: string, prefix: string): boolean {
  if (!prefix) {
    return true;
  }

  const path = requestPath.replace(/^\/+/, '').toLowerCase();

  return prefix.endsWith('/') ? path.startsWith(prefix) : path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}.git`);
}

/** The credential for a host and path among those given: the longest matching path prefix, skipping one that needs a new secret. */
export function bestMatch<Credential extends Matched>(all: readonly Credential[], host: string, requestPath: string): Credential | null {
  const wanted = host.toLowerCase();
  const matching = all.filter((credential) => credential.host === wanted && !credential.needsSignIn && isUnderPrefix(requestPath, credential.pathPrefix));

  return matching.sort((first, second) => second.pathPrefix.length - first.pathPrefix.length)[0] ?? null;
}
