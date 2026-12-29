// The accounts the person signed in to for code review, added by the gateway of a server whose users have containers: each to its own
// host's API only.
import type { GatewaySecretRule, KeptByFeature } from '@mempengy/feature-api/main';

const GITHUB_ORIGINS = ['https://api.github.com', 'https://uploads.github.com'];

function tokenOf(kept: KeptByFeature, name: string): string | undefined {
  try {
    const credential = JSON.parse(kept.secret(name) ?? '') as { accessToken?: unknown };

    return typeof credential.accessToken === 'string' ? credential.accessToken : undefined;
  } catch {
    return undefined;
  }
}

function gitLabServers(kept: KeptByFeature): { id: string; baseUrl: string }[] {
  try {
    const saved = JSON.parse(kept.file('code-review.json') ?? '{}') as { gitlabServers?: { id: string; baseUrl: string }[] };

    return saved.gitlabServers ?? [{ id: 'gitlab.com', baseUrl: 'https://gitlab.com' }];
  } catch {
    return [];
  }
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

export const gitAccountGatewaySecrets: GatewaySecretRule = {
  kind: 'git-account',
  find({ id: host }, kept) {
    if (host === 'github.com') {
      const token = tokenOf(kept, 'github:oauth');

      return token ? { origins: GITHUB_ORIGINS, headers: bearer(token) } : undefined;
    }

    for (const server of gitLabServers(kept)) {
      const url = URL.canParse(server.baseUrl) ? new URL(server.baseUrl) : undefined;
      const token = url?.host === host ? tokenOf(kept, `gitlab:${server.id}:oauth`) : undefined;
      if (url && token) {
        return { origins: [url.origin], headers: bearer(token) };
      }
    }

    return undefined;
  }
};
