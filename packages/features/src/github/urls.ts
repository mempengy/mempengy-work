// Where GitHub's API is: api.github.com for github.com, and under `/api` on a GitHub Enterprise server.
import type { GitServer } from '@mempengy/feature-api/main';

const PUBLIC_HOST = 'github.com';

export function isPublicGitHub(server: Pick<GitServer, 'host'>): boolean {
  return server.host === PUBLIC_HOST;
}

export function githubApiBase(server: Pick<GitServer, 'host' | 'baseUrl'>): string {
  return isPublicGitHub(server) ? 'https://api.github.com' : `${server.baseUrl}/api/v3`;
}

export function githubGraphqlUrl(server: Pick<GitServer, 'host' | 'baseUrl'>): string {
  return isPublicGitHub(server) ? 'https://api.github.com/graphql' : `${server.baseUrl}/api/graphql`;
}
