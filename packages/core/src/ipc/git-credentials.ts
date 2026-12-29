import type { GitCredentials } from '../git-credentials';
import type { GitApprovals } from '../git-egress/approvals';
import type { EgressPolicy } from '../git-egress/egress';
import { currentOwnerId } from '../ownership';
import type { Handlers } from './types';

/** What these channels use of the server's git services. */
export interface GitCredentialAccess {
  credentials: Pick<GitCredentials, 'canStore' | 'recentUses' | 'list' | 'add' | 'remove' | 'setAutoApproved'>;
  /** Where approvals are kept, on a server that keeps them. A token that a container carries is worth nothing without its credential. */
  approvals?: Pick<GitApprovals, 'forgetCredential'>;
  policy: EgressPolicy;
  changed(ownerId: string): Promise<void>;
}

/** The `gitCredentials` channels: the signed-in person's saved credentials. The server holds the secret; none of these returns it. */
export const gitCredentialHandlers = ({ gitCredentials: git }: { gitCredentials: GitCredentialAccess }) =>
  ({
    'gitCredentials:list': async () => {
      const ownerId = currentOwnerId();
      const canStore = git.credentials.canStore();
      const { allowUserCredentials, allowedHosts, requireApproval } = git.policy;
      let reason = '';
      if (!allowUserCredentials) {
        reason = 'Your administrator has turned off saved git credentials.';
      } else if (!canStore) {
        reason = 'This server has no encryption key set, so it cannot keep a credential safely. Ask your administrator to set PENGY_SECRET_KEY.';
      }

      const uses = await git.credentials.recentUses(ownerId, 30);

      return {
        credentials: await git.credentials.list(ownerId),
        canAdd: allowUserCredentials && canStore,
        reason,
        allowedHosts,
        isApprovalRequired: requireApproval,
        uses: uses.map(({ credentialId, host, method, path, outcome, at }) => ({
          credentialId,
          host,
          method,
          path,
          outcome,
          at
        }))
      };
    },
    'gitCredentials:add': async (_e, draft) => {
      const { allowUserCredentials, allowedHosts } = git.policy;
      if (!allowUserCredentials) {
        throw new Error('Your administrator has turned off saved git credentials.');
      }

      const host = String(draft?.host ?? '')
        .trim()
        .toLowerCase();
      if (allowedHosts.length && !allowedHosts.includes(host)) {
        throw new Error(`Credentials may only be saved for: ${allowedHosts.join(', ')}.`);
      }

      const ownerId = currentOwnerId();
      const created = await git.credentials.add(ownerId, {
        label: String(draft.label ?? ''),
        kind: draft.kind,
        host,
        pathPrefix: draft.pathPrefix,
        username: draft.username,
        secret: String(draft.secret ?? '')
      });
      await git.changed(ownerId);

      return created;
    },
    'gitCredentials:remove': async (_e, credentialId) => {
      const ownerId = currentOwnerId();
      const isRemoved = await git.credentials.remove(ownerId, String(credentialId));
      git.approvals?.forgetCredential(String(credentialId));
      await git.changed(ownerId);

      return isRemoved;
    },
    'gitCredentials:setAutoApproved': async (_e, credentialId, isAutoApproved) => {
      const ownerId = currentOwnerId();
      const isChanged = await git.credentials.setAutoApproved(ownerId, String(credentialId), !!isAutoApproved);
      await git.changed(ownerId);

      return isChanged;
    }
  }) satisfies Partial<Handlers>;
