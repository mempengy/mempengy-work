import type { GitApprovals } from '../git-egress/approvals';
import type { GitHosting } from '../git-hosting/hosting';
import { currentOwnerId } from '../ownership';
import type { Handlers } from './types';

/** What these channels use of the server's git services. */
export interface GitHostingAccess {
  hosting: GitHosting;
  /** Where approvals are kept, on a server that keeps them. An approval is worth nothing once its account is gone. */
  approvals?: Pick<GitApprovals, 'forgetCredential'>;
}

/** The `gitHosting` channels: the signed-in person's git servers and accounts. The server holds every secret; none of these returns one. */
export const gitHostingHandlers = ({ gitHosting: git }: { gitHosting: GitHostingAccess }) =>
  ({
    'gitHosting:view': () => git.hosting.view(currentOwnerId()),
    'gitHosting:addServer': (_e, draft) => git.hosting.addServer(currentOwnerId(), draft),
    'gitHosting:removeServer': (_e, serverId) => git.hosting.removeServer(currentOwnerId(), String(serverId)),
    'gitHosting:addAccount': (_e, draft) => git.hosting.addAccount(currentOwnerId(), draft),
    'gitHosting:updateAccount': (_e, accountId, update) => git.hosting.updateAccount(currentOwnerId(), String(accountId), update ?? {}),
    'gitHosting:removeAccount': async (_e, accountId) => {
      const isRemoved = await git.hosting.removeAccount(currentOwnerId(), String(accountId));
      git.approvals?.forgetCredential(String(accountId));

      return isRemoved;
    },
    'gitHosting:setAutoApproved': (_e, accountId, isAutoApproved) => git.hosting.setAutoApproved(currentOwnerId(), String(accountId), !!isAutoApproved),
    'gitHosting:verify': (_e, accountId) => git.hosting.verify(currentOwnerId(), String(accountId)),
    'gitHosting:startOAuth': (_e, request) => git.hosting.startOAuth(currentOwnerId(), request),
    'gitHosting:cancelOAuth': (_e, flowId) => git.hosting.cancelOAuth(String(flowId)),
    'gitHosting:listRepos': (_e, accountId, query) => git.hosting.listRepos(currentOwnerId(), String(accountId), query)
  }) satisfies Partial<Handlers>;
