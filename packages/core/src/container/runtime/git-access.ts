// What the agent's `credential_access` tool sees in a container: which credentials the user has, and whether to ask them.
// Approval is checked in the agent loop like every other tool approval; the control plane's git proxy enforces secret isolation,
// allowed hosts, push branch prefixes and audit.
import type { NetworkApprovals } from '../../agent/network-approvals';
import type { GitAccess } from '../../agent/tools/git-tools';
import { bestMatch } from '../../git-match';
import type { ContainerGitCredential } from '../protocol';

export function openGitAccess(credentials: () => readonly ContainerGitCredential[], networkApprovals: NetworkApprovals): { access: () => GitAccess } {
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

  return { access: () => access };
}
