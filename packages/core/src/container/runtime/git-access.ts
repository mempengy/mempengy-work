// What the agent's `credential_access` tool and the features see of git hosting in a container: the person's servers and accounts as the
// setup lists them, never a secret. Approval is checked in the agent loop like every other tool approval; the control plane's git address
// and gateway keep the secrets, and enforce allowed hosts, push branch prefixes and audit.
import type { GitAccountInfo } from '@mempengy/shared/git-hosting/types';
import type { NetworkApprovals } from '../../agent/network-approvals';
import type { GitAccess } from '../../agent/tools/git-tools';
import type { GitProvider } from '../../git-hosting/contract';
import { createFeatureGitHosting, type FeatureGitHosting, type PortServer } from '../../git-hosting/feature-port';
import { bestMatch } from '../../git-match';
import type { ContainerGitAccount, ContainerSetup } from '../protocol';
import { createGatewayFetch } from './gateway';
import type { ControlSession } from './session';

/** An account as the setup lists it, in the shape a feature sees. The control plane decides what is usable; the rest is not known here. */
function infoOf(account: ContainerGitAccount): GitAccountInfo {
  return {
    id: account.id,
    serverId: account.serverId,
    providerId: account.providerId,
    host: account.host,
    label: account.label,
    method: account.method,
    username: '',
    identity: '',
    scopes: '',
    pathPrefix: account.pathPrefix,
    isAutoApproved: !account.isAsked,
    needsSignIn: false,
    createdAt: 0
  };
}

export function openGitAccess(
  setup: () => Pick<ContainerSetup, 'gitServers' | 'gitAccounts'>,
  networkApprovals: NetworkApprovals,
  parts?: { session: ControlSession; providers: readonly GitProvider[] }
): { access: () => GitAccess; featurePort?: () => FeatureGitHosting } {
  const allowed = new Map<string, Set<string>>();
  const find = (host: string, path: string) => bestMatch(setup().gitAccounts, host, path);
  networkApprovals.bindGit({
    needsApproval: (chatId, { host, path }) => {
      const match = host ? find(host, `/${path ?? ''}`) : undefined;

      return !!match?.isAsked && !allowed.get(chatId)?.has(match.id);
    },
    forget: (chatId) => allowed.delete(chatId)
  });
  const access: GitAccess = {
    describe: async () => [...setup().gitAccounts],
    find: async (_chatId, host, path) => find(host, path),
    allow: (chatId, accountId) => {
      const granted = allowed.get(chatId) ?? new Set<string>();
      granted.add(accountId);
      allowed.set(chatId, granted);
    }
  };

  if (!parts) {
    return { access: () => access };
  }

  const { session, providers } = parts;
  const servers = async (): Promise<PortServer[]> =>
    setup().gitServers.flatMap((info) => {
      const provider = providers.find((candidate) => candidate.id === info.providerId);
      const server = { id: info.id, providerId: info.providerId, baseUrl: info.baseUrl, host: info.host, label: info.label, origin: info.origin };

      return provider && !info.problem ? [{ info, server, provider }] : [];
    });
  // Secrets stay on the control plane: features call their hosts through the gateway, which adds the account's token.
  const port = createFeatureGitHosting({
    servers,
    accounts: async () => setup().gitAccounts.map(infoOf),
    httpFor: (_entry, account) => createGatewayFetch(session, 'git-account', account.id),
    // Git in a container is already pointed at the control plane, which adds the account.
    gitEnv: async () => ({ env: {}, release: () => undefined })
  });

  return { access: () => access, featurePort: () => port };
}
