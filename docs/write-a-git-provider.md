# Write a Git Provider

A git provider plugs into Mempengy Work as a feature contributing `gitProviders` on both its main and renderer halves. Nothing in `packages/core`, `packages/shared`, `packages/ui`, or `packages/features/src/code-review` names a provider.

Core owns all secrets, OAuth flows (device code and PKCE), token refresh, egress proxying, and the container gateway. Providers only describe their endpoints/transport and adapt API responses using an already-authenticated `GitHttp` client.

## 1. Files to create

Add a provider feature with id `<id>` (lowercase letters, digits, and dashes):

```
packages/shared/src/features/<id>/
  shared.ts         FeatureManifest ({ id: '<id>' })

packages/features/src/<id>/
  provider.ts       defineGitProvider({ ... })
  review.ts         optional GitReviewApi implementation
  main.ts           MainFeature { manifest, gitProviders: [<id>Provider] }
  renderer.ts       RendererFeature { manifest, gitProviders: [<id>View] }
  <Name>Icon.tsx    SVG icon component ({ size?: number })
```

Register the feature in the three registry files:
- `packages/shared/src/features/registry.ts`
- `packages/features/src/main.ts`
- `packages/features/src/renderer.ts`

## 2. The main contract (`defineGitProvider`)

Import `defineGitProvider` and contract types from `@mempengy/feature-api/main`:

- **`id`**: Stored on `git_servers` and `git_accounts`.
- **`publicServers`**: Public instances (e.g. `[{ id: 'github', baseUrl: 'https://github.com', label: 'GitHub' }]`), or `[]` for self-host-only providers.
- **`canSelfHost`**: Whether users and admins can add custom `baseUrl` servers for this provider.
- **`auth`**:
  - `methods`: Ordered list of `'oauth' | 'token' | 'password'`.
  - `oauth`: Optional `{ flow: 'device' | 'pkce', clientType: 'public' | 'confidential', clientAuth?: 'body' | 'basic', encoding?: 'form' | 'json', scopes, endpoints(server), builtInClientId?(server) }`. Confidential clients only run OAuth on a Hub (where client secrets are kept); standalone desktop falls back to token sign-in.
  - `requiredScopes`: Optional list of scope sets (any one set satisfies the check, e.g. `[['api'], ['read_api']]`).
  - `setupHelp(server)`: Returns `{ tokenUrl, appRegistrationUrl }`.
- **`transport`**:
  - `cloneUsername`: Username paired with a token for HTTP Basic smart-git auth (e.g. `'x-access-token'`, `'oauth2'`).
  - `apiOrigins(server)`: Origins that may receive Bearer tokens for this server (used by `GitHttp`, `GitEgress`, and the container gateway).
  - `isApiPath(path)`: Whether a request path on the server's host takes Bearer auth (API) vs. Basic auth (git).
  - `cliEnv`: Optional dummy environment variables injected when commands run through the egress proxy (e.g. `{ GH_TOKEN: 'proxy-injected' }`).
- **`remotes`**:
  - `recognizesHost?(host)`: Optional hint for unrecognized remotes.
  - `parseChangeRequestPath(server, path)`: Parses a path under `server.baseUrl` into `{ slug, number } | null`.
  - `repoUrl(server, slug)` / `cloneUrl(server, slug)`.
- **`identify(http, server)`**: Returns `{ handle?, scopes? }` or throws if the token is rejected.
- **`repos?(http, server, query?)`**: Optional repository picker for cloning projects.
- **`review?`**: Optional `GitReviewApi` (`filters`, `listRepos`, `listChangeRequests`, `loadChangeRequest`, `findChangeRequestByCommit`, `createThread`, `reply`, `setResolved`, `deleteComment`, `readFile`, and optional `blame`). Every call receives a `GitHttp` already signed in to the right account for that repository.

## 3. The renderer view

In `renderer.ts`, contribute a `GitProviderView` entry:
- `id`, `name`, optional `selfHostedName`, `icon`
- Optional `changeRequest` nouns (`one`, `many`, `short`, `numbered(n)`) and `filterLabels` for code review
- Optional `tokenHint` and `baseUrlExample` for the sign-in dialog

## 4. Verification

Run:
```bash
npm run format
npm run lint
npm run typecheck
npm test
```

`tests/git-providers-contract.test.ts` automatically picks up every registered provider and verifies `defineGitProvider`, HTTPS setup help URLs, remote/clone URL formatting, matching renderer view, and review filters. `tests/git-provider-names.test.ts` ensures no provider name leaks into core, shared, UI, or code review.
