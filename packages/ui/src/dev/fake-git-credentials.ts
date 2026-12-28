import type { Answers } from './fake-answers';

/** Saved git credentials for the dev preview, which has no server. */
export const fakeGitCredentials = {
  'gitCredentials:list': async () => ({
    credentials: [
      {
        id: 'g1',
        label: 'Work GitHub',
        kind: 'github',
        host: 'github.com',
        pathPrefix: 'acme',
        username: '',
        isAutoApproved: false,
        needsSignIn: false,
        createdAt: 0
      }
    ],
    canAdd: true,
    reason: '',
    allowedHosts: [],
    isApprovalRequired: true,
    uses: []
  }),
  'gitCredentials:add': async (draft) => ({
    id: 'g2',
    label: draft.label,
    kind: draft.kind,
    host: draft.host,
    pathPrefix: draft.pathPrefix ?? '',
    username: draft.username ?? '',
    isAutoApproved: false,
    needsSignIn: false,
    createdAt: 0
  }),
  'gitCredentials:remove': async () => true,
  'gitCredentials:setAutoApproved': async () => true
} satisfies Answers;
