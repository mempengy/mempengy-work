# @mempengy/hub-sdk

Contract types, helpers and conformance checks for server modules. A module is administrator-installed code that runs inside the server process. There are three kinds, all loaded by one loader (`apps/server/src/modules/loader.ts`).

| Kind               | Decides                      | Default export                          |
| ------------------ | ---------------------------- | --------------------------------------- |
| `authenticator`    | who is signed in             | `(options, context) => Authenticator`   |
| `provisioner`      | where a workspace runs       | `(options, context) => Provisioner`     |
| `model-authorizer` | which models a user may call | `(options, context) => ModelAuthorizer` |

Import only what you need: `@mempengy/hub-sdk/authenticator`, `/provisioner`, `/model-authorizer`, `/context`, `/errors`, `/json`, `/version`, and `/testing` (conformance helpers, not for production code).

## Contract at a glance

- `apiVersion` is `1`. Declare it as `export const apiVersion = 1` or on the object you return. The server refuses other versions. A model authorizer with no `apiVersion` is treated as version 1 (Stage 2 modules).
- `context` is the second factory argument: `configDir`, a redacting `logger`, a `fetch` with a timeout and redirects off, and `render(template, scope)` for `{identity.<attribute>}` and `{projectId}`. `render` rejects values that are empty or contain `/`, `..` or a NUL byte. Authenticators also get `callbackUrl`. Older modules may ignore `context`.
- Throw `ModuleConfigError` from a factory for bad `options`, so the server fails at startup. Throw `AuthenticationError` (`denied`, `invalid`, `unavailable`, `expired`) or `ProvisionError` (`capacity`, `quota`, `image`, `timeout`, `invalidIdentity`) for expected failures. Errors can reach logs: never put secrets in a message.
- Model authorizers fail closed: a throw, a timeout or a malformed decision is a denial. See `ModelAuthorizer` for the shape; `checkModelAuthorizerConformance` in `/testing` checks it.

Authenticators return the optional human-readable user display name in `AuthResult.name`. It is separate from the authenticator’s own sign-in button label.

## Write a module with a path

Create a file next to the server configuration and name it with a path (a value that starts with `.` or `/`). It resolves against the configuration folder.

```js
// ./authorizers/internal.mjs
export const apiVersion = 1;

export default function createAuthorizer(options, context) {
  return {
    apiVersion: 1,
    async authorize({ user, provider, model, signal }) {
      const response = await context.fetch(`${options.url}/check`, { signal, method: 'POST', body: JSON.stringify({ user: user.id, model: model.id }) });
      return response.ok ? { allowed: true, headers: {}, cacheTtlSeconds: 60 } : { allowed: false, cacheTtlSeconds: 10 };
    }
  };
}
```

```yaml
modelAuthorizers:
  internal:
    module: ./authorizers/internal.mjs
    options: { url: https://policy.internal }
```

## How a name is resolved

1. A path (starts with `.` or `/`): relative to the configuration folder.
2. A bundled package name such as `@mempengy/model-authorizer-groups`: shipped inside the server, so no install step. A bundled name cannot be replaced from `modulesDir`; the server refuses to start if a copy exists there.
3. Any other package name: read from `modulesDir` (default `<configDir>/node_modules`) through the package's `exports["."]` (`import`, then `default`), or `module`, `main`, `index.js`.

The server never runs npm. Only modules named in the configuration are imported, and only when needed. It logs each module's resolved path and version at startup. An optional `modules.allow` list restricts which names and paths may load:

```yaml
modulesDir: /opt/mempengy/modules
modules:
  allow: ['@mempengy/model-authorizer-groups', ./authorizers/internal.mjs]
```

A module is fully trusted code in the server process. Pin versions and use a lockfile.

## Publish a package

Depend on this SDK as a peer dependency and point `exports` at a built, ESM entry:

```json
{
  "name": "@your-scope/mempengy-authenticator-ldap",
  "version": "1.0.0",
  "type": "module",
  "exports": { ".": "./dist/index.js" },
  "peerDependencies": { "@mempengy/hub-sdk": "^0.1.0" }
}
```

Export the factory as `default` and declare `apiVersion`. Install `@mempengy/hub-sdk` from npm (or `@mempengy/hub-sdk@snapshot` for pre-release builds from `dev`). The built-in modules in this repository (`modules/*`) remain bundled in the server and private.
