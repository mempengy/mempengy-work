import type { GitAuthService } from '../git-auth';
import { GITLAB_REDIRECT_URI } from '../git-auth';
import { normalizeGitHost, type GitCredentials } from '../git-credentials';
import type { GitApprovals } from '../git-egress/approvals';
import type { EgressPolicy } from '../git-egress/egress';
import { currentOwnerId } from '../ownership';
import type { Handlers } from './types';

/** What these channels use of the server's git services. */
export interface GitCredentialAccess {
  credentials: Pick<GitCredentials, 'canStore' | 'recentUses' | 'list' | 'get' | 'add' | 'update' | 'remove' | 'setAutoApproved'>;
  auth?: Pick<GitAuthService, 'verifyRawToken' | 'verifyCredential' | 'startOAuth' | 'cancelOAuth' | 'listRepos'>;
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
      const { allowUserCredentials, allowedHosts, requireApproval, pushBranchPrefix } = git.policy;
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
        pushBranchPrefix: pushBranchPrefix ?? '',
        gitlabRedirectUri: GITLAB_REDIRECT_URI,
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

      const host = normalizeGitHost(String(draft?.host ?? ''));
      if (allowedHosts.length && !allowedHosts.includes(host)) {
        throw new Error(`Credentials may only be saved for: ${allowedHosts.join(', ')}.`);
      }

      let verifiedAccount = '';
      let verifiedScopes = '';
      if (draft.shouldVerify && git.auth) {
        const result = await git.auth.verifyRawToken(draft.kind, host, draft.baseUrl, String(draft.secret ?? ''));
        if (!result.isValid) {
          throw new Error(result.error || `Could not verify credentials for ${host}.`);
        }

        verifiedAccount = result.account ?? '';
        verifiedScopes = result.scopes ?? '';
      }

      const ownerId = currentOwnerId();
      const created = await git.credentials.add(ownerId, {
        label: String(draft.label ?? ''),
        kind: draft.kind,
        authMethod: draft.kind === 'password' ? 'password' : 'pat',
        host,
        baseUrl: draft.baseUrl,
        pathPrefix: draft.pathPrefix,
        username: draft.username,
        secret: String(draft.secret ?? ''),
        account: verifiedAccount,
        scopes: verifiedScopes,
        isAutoApproved: draft.isAutoApproved
      });
      await git.changed(ownerId);

      return created;
    },
    'gitCredentials:update': async (_e, credentialId, patch) => {
      const ownerId = currentOwnerId();
      const existing = await git.credentials.get(ownerId, String(credentialId));
      if (!existing) {
        throw new Error('Credential not found.');
      }

      let verifiedAccount: string | undefined;
      let verifiedScopes: string | undefined;
      if (patch.secret && patch.shouldVerify && git.auth) {
        const result = await git.auth.verifyRawToken(existing.kind, existing.host, existing.baseUrl, patch.secret);
        if (!result.isValid) {
          throw new Error(result.error || `Could not verify credentials for ${existing.host}.`);
        }

        verifiedAccount = result.account;
        verifiedScopes = result.scopes;
      }

      const updated = await git.credentials.update(ownerId, String(credentialId), {
        ...(patch.label !== undefined ? { label: patch.label } : {}),
        ...(patch.pathPrefix !== undefined ? { pathPrefix: patch.pathPrefix } : {}),
        ...(patch.username !== undefined ? { username: patch.username } : {}),
        ...(patch.secret !== undefined
          ? { secret: patch.secret, authMethod: existing.kind === 'password' ? 'password' : 'pat', refreshToken: '', expiresAt: null }
          : {}),
        ...(patch.clientId !== undefined ? { clientId: patch.clientId } : {}),
        ...(patch.isAutoApproved !== undefined ? { isAutoApproved: patch.isAutoApproved } : {}),
        ...(verifiedAccount !== undefined ? { account: verifiedAccount } : {}),
        ...(verifiedScopes !== undefined ? { scopes: verifiedScopes } : {})
      });
      if (!updated) {
        throw new Error('Credential not found.');
      }

      await git.changed(ownerId);

      return updated;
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
    },
    'gitCredentials:verify': async (_e, credentialId) => {
      if (!git.auth) {
        throw new Error('Git verification is not available on this host.');
      }

      return git.auth.verifyCredential(currentOwnerId(), String(credentialId));
    },
    'gitCredentials:startOAuth': async (_e, request) => {
      if (!git.auth) {
        throw new Error('Git OAuth sign-in is not available on this host.');
      }

      return git.auth.startOAuth(currentOwnerId(), request);
    },
    'gitCredentials:cancelOAuth': async (_e, flowId) => {
      git.auth?.cancelOAuth(String(flowId));
    },
    'gitCredentials:listRepos': async (_e, credentialId, query) => {
      if (!git.auth) {
        return [];
      }

      return git.auth.listRepos(currentOwnerId(), String(credentialId), query);
    }
  }) satisfies Partial<Handlers>;
