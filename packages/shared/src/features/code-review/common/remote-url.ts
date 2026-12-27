import type { DetectedRemote } from './types';

export type ParsedReviewUrl =
  { source: 'github'; owner: string; repo: string; number: number } | { source: 'gitlab'; baseUrl: string; host: string; projectPath: string; iid: number };

/** Parses a git remote URL (SSH or HTTPS) into a normalized host and repository slug. */
export function parseGitRemoteUrl(remoteUrl: string, knownGitLabHosts: readonly string[] = []): DetectedRemote | null {
  const trimmed = remoteUrl.trim();
  if (!trimmed) {
    return null;
  }

  let host = '';
  let path = '';

  const sshMatch = /^(?:ssh:\/\/)?(?:[^@]+@)?([^:/]+)(?::\d+)?[:/](.+)$/.exec(trimmed);
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const parsed = new URL(trimmed);
      host = parsed.hostname.toLowerCase();
      path = parsed.pathname.replace(/^\/+/, '');
    } catch {
      return null;
    }
  } else if (sshMatch) {
    host = sshMatch[1].toLowerCase();
    path = sshMatch[2].replace(/^\/+/, '');
  } else {
    return null;
  }

  const repoSlug = path.replace(/\.git$/i, '').replace(/\/+$/, '');
  if (!host || !repoSlug || !repoSlug.includes('/')) {
    return null;
  }

  if (host === 'github.com') {
    return { source: 'github', host, repoSlug };
  }

  const normalizedHosts = new Set(['gitlab.com', ...knownGitLabHosts.map((item) => normalizeHost(item))]);
  if (normalizedHosts.has(host) || host.includes('gitlab')) {
    return { source: 'gitlab', host, repoSlug };
  }

  return null;
}

/** Parses a pasted GitHub PR URL or GitLab MR URL (cloud or self-hosted). */
export function parseReviewUrl(raw: string): ParsedReviewUrl | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split('/').filter(Boolean);

  // GitHub PR: https://github.com/{owner}/{repo}/pull/{number}
  if (host === 'github.com' && segments.length >= 4 && segments[2] === 'pull') {
    const number = Number(segments[3]);
    if (Number.isInteger(number) && number > 0) {
      return { source: 'github', owner: segments[0], repo: segments[1], number };
    }
  }

  // GitLab MR: https://{host}/{group...}/{project}/-/merge_requests/{iid}
  const dashIndex = segments.indexOf('-');
  if (dashIndex >= 2 && segments[dashIndex + 1] === 'merge_requests' && segments[dashIndex + 2]) {
    const iid = Number(segments[dashIndex + 2]);
    if (Number.isInteger(iid) && iid > 0) {
      const projectPath = segments.slice(0, dashIndex).join('/');

      return { source: 'gitlab', baseUrl: `${parsed.protocol}//${parsed.host}`, host, projectPath, iid };
    }
  }

  // Legacy GitLab MR URL without `/-/`
  const mrIndex = segments.indexOf('merge_requests');
  if (mrIndex >= 2 && segments[mrIndex + 1]) {
    const iid = Number(segments[mrIndex + 1]);
    if (Number.isInteger(iid) && iid > 0) {
      const projectPath = segments.slice(0, mrIndex).join('/');

      return { source: 'gitlab', baseUrl: `${parsed.protocol}//${parsed.host}`, host, projectPath, iid };
    }
  }

  return null;
}

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const parsed = new URL(withScheme);

  return `${parsed.protocol}//${parsed.host}`;
}

export function normalizeHost(raw: string): string {
  try {
    return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase();
  } catch {
    return raw.trim().toLowerCase();
  }
}
