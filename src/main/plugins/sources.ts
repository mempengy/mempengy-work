import { isRecord, str } from '../../shared/guards';
import { copy } from '../../themes/active';

export type Resolved =
  { kind: 'relative'; path: string } | { kind: 'github'; repo: string; ref?: string; sha?: string; subdir?: string } | { kind: 'unsupported'; reason: string };

export const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function githubRepo(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.hostname !== 'github.com') {
      return null;
    }

    const m = /^\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(u.pathname);

    return m && REPO.test(`${m[1]}/${m[2]}`) ? `${m[1]}/${m[2]}` : null;
  } catch {
    return null;
  }
}

/** The ways a marketplace entry can say where its plugin lives. Only GitHub and in-repo paths are supported. */
export function resolveSource(s: unknown): Resolved {
  const unrecognised: Resolved = { kind: 'unsupported', reason: copy.system.plugins.unrecognised };
  if (typeof s === 'string') {
    return s.startsWith('./') || s === '.' ? { kind: 'relative', path: s } : unrecognised;
  }

  if (!isRecord(s)) {
    return unrecognised;
  }

  const type = s.source;
  const ref = str(s.ref);
  const sha = typeof s.sha === 'string' && /^[0-9a-f]{7,40}$/i.test(s.sha) ? s.sha : undefined;
  if (type === 'github' && typeof s.repo === 'string' && REPO.test(s.repo)) {
    return { kind: 'github', repo: s.repo, ref, sha };
  }

  if (type === 'url' || type === 'git-subdir') {
    const repo = typeof s.url === 'string' ? githubRepo(s.url) : null;
    if (!repo) {
      return { kind: 'unsupported', reason: copy.system.plugins.outsideGithub };
    }

    return { kind: 'github', repo, ref, sha, subdir: type === 'git-subdir' ? str(s.path) : undefined };
  }

  if (type === 'command') {
    return { kind: 'unsupported', reason: copy.system.plugins.byCommand };
  }

  return unrecognised;
}
