// Any git server over HTTPS, signed in to with a user name and password (or a token used as one). It has no API the app knows, so it
// lists no repositories and has no review: git itself is all it serves.
import { defineGitProvider } from '@mempengy/feature-api/main';

export const plainGitProvider = defineGitProvider({
  id: 'plain-git',
  publicServers: [],
  canSelfHost: true,
  auth: {
    methods: ['password'],
    setupHelp: (server) => ({ tokenUrl: server.baseUrl, appRegistrationUrl: server.baseUrl })
  },
  transport: {
    cloneUsername: '',
    apiOrigins: () => [],
    isApiPath: () => false
  },
  remotes: {
    parseChangeRequestPath: () => null,
    repoUrl: (server, slug) => `${server.baseUrl}/${slug}`,
    cloneUrl: (server, slug) => `${server.baseUrl}/${slug}.git`
  },
  identify: async (_http, server) => {
    throw new Error(`${server.label} has no API to ask who a token belongs to.`);
  }
});
