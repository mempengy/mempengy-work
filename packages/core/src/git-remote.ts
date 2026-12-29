// The address a repository is cloned from: what counts as one, and how one is kept.

const REMOTE_GIT_URL = /^(?:https?:\/\/|ssh:\/\/|git@)[^\s]+$/;

export const MAX_REMOTE_URL = 2000;

export function isRemoteGitUrl(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_REMOTE_URL && REMOTE_GIT_URL.test(value.trim());
}

/** Without a user name or password of a web address: those are credentials, and a container is never given one. */
export function withoutRemoteSignIn(address: string): string {
  const trimmed = address.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    return trimmed.replace(/^(ssh:\/\/[^/@:]+):[^/@]*@/i, '$1@');
  }

  return trimmed.replace(/^(https?:\/\/)[^/?#]*@/i, '$1');
}
