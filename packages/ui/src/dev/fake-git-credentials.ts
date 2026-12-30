import type { Answers } from './fake-answers';

/** Saved git credentials for the dev preview, which has no server. */
export const fakeGitCredentials = {
  'gitCredentials:list': async () => ({
    credentials: [
      {
        id: 'g1',
        label: 'Work GitHub',
        kind: 'github',
        authMethod: 'oauth',
        host: 'github.com',
        baseUrl: '',
        pathPrefix: 'acme/',
        username: '',
        account: '@demo',
        scopes: 'repo read:user',
        isAutoApproved: false,
        needsSignIn: false,
        createdAt: 0
      }
    ],
    canAdd: true,
    reason: '',
    allowedHosts: [],
    pushBranchPrefix: '',
    gitlabRedirectUri: 'http://127.0.0.1:43821/callback',
    isApprovalRequired: true,
    uses: []
  }),
  'gitCredentials:add': async (draft) => ({
    id: 'g2',
    label: draft.label,
    kind: draft.kind,
    authMethod: draft.kind === 'password' ? 'password' : 'pat',
    host: draft.host,
    baseUrl: draft.baseUrl ?? '',
    pathPrefix: draft.pathPrefix ?? '',
    username: draft.username ?? '',
    account: '',
    scopes: '',
    isAutoApproved: !!draft.isAutoApproved,
    needsSignIn: false,
    createdAt: Date.now()
  }),
  'gitCredentials:update': async (credentialId, patch) => ({
    id: credentialId,
    label: patch.label ?? 'Work GitHub',
    kind: 'github',
    authMethod: 'pat',
    host: 'github.com',
    baseUrl: '',
    pathPrefix: patch.pathPrefix ?? '',
    username: patch.username ?? '',
    account: '',
    scopes: '',
    isAutoApproved: !!patch.isAutoApproved,
    needsSignIn: false,
    createdAt: Date.now()
  }),
  'gitCredentials:remove': async () => true,
  'gitCredentials:setAutoApproved': async () => true,
  'gitCredentials:verify': async () => ({ isValid: true, account: '@demo', scopes: 'repo read:user' }),
  'gitCredentials:startOAuth': async () => ({
    flowId: 'fake-flow',
    kind: 'device',
    userCode: 'DEMO-1234',
    verificationUri: 'https://github.com/login/device',
    expiresAt: Date.now() + 600_000
  }),
  'gitCredentials:cancelOAuth': async () => undefined,
  'gitCredentials:listRepos': async () => [
    {
      id: '1',
      fullName: 'acme/web-console',
      name: 'web-console',
      cloneUrl: 'https://github.com/acme/web-console.git',
      webUrl: 'https://github.com/acme/web-console',
      isPrivate: true,
      defaultBranch: 'main',
      language: 'TypeScript'
    }
  ]
} satisfies Answers;
