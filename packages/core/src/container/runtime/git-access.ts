// What the agent's `credential_access` tool sees in a container: which credentials the user has, and whether to ask them.
// Approval is checked in the agent loop like every other tool approval; the control plane's git proxy enforces secret isolation,
// allowed hosts, push branch prefixes and audit.
import type { NetworkApprovals } from '../../agent/network-approvals';
import type { GitAccess } from '../../agent/tools/git-tools';
import type { FeatureGitAuth } from '../../contrib-host/types';
import { bestMatch } from '../../git-match';
import type { ContainerGitCredential } from '../protocol';
import { createGatewayFetch } from './gateway';
import type { ControlSession } from './session';

export function openGitAccess(
  credentials: () => readonly ContainerGitCredential[],
  networkApprovals: NetworkApprovals,
  session?: ControlSession
): { access: () => GitAccess; featureAuth?: () => FeatureGitAuth } {
  const allowed = new Map<string, Set<string>>();
  const find = (host: string, path: string) => bestMatch(credentials(), host, path);
  networkApprovals.bindGit({
    needsApproval: (chatId, { host, path }) => {
      const match = host ? find(host, `/${path ?? ''}`) : undefined;

      return !!match?.isAsked && !allowed.get(chatId)?.has(match.id);
    },
    forget: (chatId) => allowed.delete(chatId)
  });
  const access: GitAccess = {
    describe: async () => [...credentials()],
    find: async (_chatId, host, path) => find(host, path),
    allow: (chatId, credentialId) => {
      const granted = allowed.get(chatId) ?? new Set<string>();
      granted.add(credentialId);
      allowed.set(chatId, granted);
    }
  };

  if (!session) {
    return { access: () => access };
  }

  // Secrets stay on the control plane: features in a container call git host APIs through the gateway instead of reading tokens.
  const featureAuth: FeatureGitAuth = {
    list: async () => [],
    tokenFor: async () => null,
    tokenById: async () => null,
    markNeedsSignIn: async () => undefined,
    fetchFor: (host: string, baseFetch?: typeof fetch): typeof fetch => {
      const send = createGatewayFetch(session, 'git-account', host, baseFetch);

      return async (input, init) => {
        const hasCredential = credentials().some((credential) => credential.host.toLowerCase() === host.toLowerCase());
        if (!hasCredential) {
          throw new Error(`Sign in to ${host === 'github.com' ? 'GitHub' : host} first.`);
        }

        return send(input, init);
      };
    }
  };

  return { access: () => access, featureAuth: () => featureAuth };
}
