# Hub authentication

The Hub signs people in through **authenticator modules**. A module only proves who someone is. The Hub owns everything else: sessions, cookies, CSRF, rate limiting, the callback routes, single-use browser-bound `state`, the user ID (`<authenticatorId>:<subject>`), all HTML, attributes, groups to roles, sealed secrets, refresh and logout.

Start the server with `--hub-config hub.yaml` (or `PENGY_HUB_CONFIG`). Set `PENGY_SESSION_KEY` to a long random value so sealed secrets survive restarts. In Hub mode the master access token is not accepted anywhere, and `?token=` links are gone.

## Configuration

```yaml
version: 1
publicUrl: https://pengy.example.com # callbacks are `${publicUrl}/auth/<id>/callback`
modulesDir: ./modules # third-party modules; bundled `@mempengy/*` cannot be replaced from here
modules:
  allow: ['@mempengy/authenticator-oidc', '@mempengy/authenticator-token']
authenticators:
  sso:
    module: '@mempengy/authenticator-oidc'
    displayName: Company SSO
    options:
      issuer: https://login.example.com
      clientId: pengy
      clientSecret: { env: OIDC_CLIENT_SECRET } # secrets come from the environment
      groupsClaim: groups
    attributes: # values the Hub validates before a session starts
      username: { claim: preferred_username, as: path-segment }
      shellLimit: { claim: shell_limit, as: integer, min: 1, max: 8, fallback: 2 }
    refreshAfterSeconds: 3600
    maxClaimAgeSeconds: 86400
roles:
  admin: { groups: [pengy-admins] }
```

`{env: NAME}` is read at start-up. `fallback` applies only when a claim is missing; a present but invalid value always ends the sign-in.

## Bundled authenticators

| Module                            | Kind        | Use                                                              |
| --------------------------------- | ----------- | ---------------------------------------------------------------- |
| `@mempengy/authenticator-token`   | credentials | One shared access token (at least 16 characters), for small teams and bootstrapping. |
| `@mempengy/authenticator-oidc`    | redirect    | OpenID Connect, code flow with PKCE, asymmetric ID-token algorithms only. |

OAuth2 and SAML authenticators are still to come.

## Failure handling

Failures are `denied`, `invalid`, `unavailable`, `expired`, plus the Hub's own `throttled`, `attribute` and `unknown`. Throttling is per client address and per username (5 failures in 15 minutes). A module that crashes is logged by class name only. An unknown user and a wrong password fail identically. If a module is unavailable during refresh, the session stays until `maxClaimAgeSeconds`; a different subject or an invalid attribute ends it.

## Writing a module

Use `checkAuthenticatorConformance` from `@mempengy/hub-sdk/testing` against your module with fixtures for valid, wrong, tampered, expired and wrong-audience cases.
