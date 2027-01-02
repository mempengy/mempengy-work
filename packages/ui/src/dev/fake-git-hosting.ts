import type { GitAccountInfo, GitServerInfo } from '@mempengy/shared/git-hosting/types';
import type { Answers } from './fake-answers';

const server: GitServerInfo = {
  id: 'example',
  providerId: 'plain-git',
  baseUrl: 'https://git.example.com',
  host: 'git.example.com',
  label: 'Example Git',
  origin: 'user',
  methods: ['password'],
  canReview: false,
  tokenUrl: 'https://git.example.com',
  appRegistrationUrl: 'https://git.example.com'
};

const account: GitAccountInfo = {
  id: 'g1',
  serverId: server.id,
  providerId: server.providerId,
  host: server.host,
  label: 'Work account',
  method: 'password',
  username: 'demo',
  identity: '',
  scopes: '',
  pathPrefix: 'acme/',
  isAutoApproved: false,
  needsSignIn: false,
  createdAt: 0
};

/** Git servers and accounts for the dev preview, which has no server. */
export const fakeGitHosting = {
  'gitHosting:view': async () => ({
    servers: [server],
    providers: [{ id: 'plain-git', canSelfHost: true, hasOAuth: false }],
    accounts: [account],
    canAdd: true,
    reason: '',
    canAddServers: true,
    allowedHosts: [],
    pushBranchPrefix: '',
    oauthRedirectUri: 'http://127.0.0.1:43821/callback',
    isApprovalRequired: true,
    uses: []
  }),
  'gitHosting:addServer': async (draft) => ({
    ...server,
    id: 'added',
    baseUrl: draft.baseUrl,
    host: new URL(draft.baseUrl).hostname,
    providerId: draft.providerId
  }),
  'gitHosting:removeServer': async () => true,
  'gitHosting:addAccount': async (draft) => ({ ...account, id: 'g2', serverId: draft.serverId, label: draft.label ?? account.label, method: draft.method }),
  'gitHosting:updateAccount': async (accountId, update) => ({ ...account, id: accountId, label: update.label ?? account.label }),
  'gitHosting:removeAccount': async () => true,
  'gitHosting:setAutoApproved': async () => true,
  'gitHosting:verify': async () => ({ isValid: true }),
  'gitHosting:startOAuth': async () => ({ flowId: '', kind: 'token_required', reason: 'The preview has no server to sign in to.' }),
  'gitHosting:cancelOAuth': async () => undefined,
  'gitHosting:listRepos': async () => []
} satisfies Answers;
