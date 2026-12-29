// What the agent's `credential_access` tool sees in a container: which credentials the user has, and whether to ask them. Allowing is
// not done here. The control plane takes the yes from the person's own answer to the card, and only that opens its git address.
import type { NetworkApprovals } from '../../agent/network-approvals';
import type { GitAccess } from '../../agent/tools/git-tools';
import { bestMatch } from '../../git-match';
import type { ContainerGitCredential } from '../protocol';

export function openGitAccess(credentials: () => readonly ContainerGitCredential[], networkApprovals: NetworkApprovals): { access: () => GitAccess } {
  const find = (host: string, path: string) => bestMatch(credentials(), host, path);
  // Asked at every call: the control plane may have forgotten a yes, and only a new answer gives another.
  networkApprovals.bindGit({
    needsApproval: (_chatId, { host, path }) => !!host && !!find(host, `/${path ?? ''}`)?.isAsked,
    forget: () => undefined
  });
  const access: GitAccess = {
    describe: async () => [...credentials()],
    find: async (_chatId, host, path) => find(host, path),
    allow: () => undefined
  };

  return { access: () => access };
}
