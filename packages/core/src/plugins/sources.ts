import { isRecord, str } from '@mempengy/shared/guards';
import { copy } from '@mempengy/themes/active';

export type Resolved =
  { kind: 'relative'; path: string } | { kind: 'github'; repo: string; ref?: string; sha?: string; subdir?: string } | { kind: 'unsupported'; reason: string };

export const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function githubRepo(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') {
      return null;
    }

    const match = /^\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(parsed.pathname);

    return match && REPO.test(`${match[1]}/${match[2]}`) ? `${match[1]}/${match[2]}` : null;
  } catch {
    return null;
  }
}

const unrecognised = (): Resolved => ({ kind: 'unsupported', reason: copy.system.plugins.unrecognised });

/** A source that names a repository by `github` name or URL. */
function fromRepository(source: Record<string, unknown>): Resolved {
  const type = source.source;
  const ref = str(source.ref);
  const sha = typeof source.sha === 'string' && /^[0-9a-f]{7,40}$/i.test(source.sha) ? source.sha : undefined;
  if (type === 'github' && typeof source.repo === 'string' && REPO.test(source.repo)) {
    return { kind: 'github', repo: source.repo, ref, sha };
  }

  if (type !== 'url' && type !== 'git-subdir') {
    return unrecognised();
  }

  const repo = typeof source.url === 'string' ? githubRepo(source.url) : null;
  if (!repo) {
    return { kind: 'unsupported', reason: copy.system.plugins.outsideGithub };
  }

  return { kind: 'github', repo, ref, sha, subdir: type === 'git-subdir' ? str(source.path) : undefined };
}

/** The ways a marketplace entry can say where its plugin lives. Only GitHub and in-repo paths are supported. */
export function resolveSource(source: unknown): Resolved {
  if (typeof source === 'string') {
    return source.startsWith('./') || source === '.' ? { kind: 'relative', path: source } : unrecognised();
  }

  if (!isRecord(source)) {
    return unrecognised();
  }

  return source.source === 'command' ? { kind: 'unsupported', reason: copy.system.plugins.byCommand } : fromRepository(source);
}
