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

| Module                          | Kind        | Use                                                                                  |
| ------------------------------- | ----------- | ------------------------------------------------------------------------------------ |
| `@mempengy/authenticator-token` | credentials | One shared access token (at least 16 characters), for small teams and bootstrapping. |
| `@mempengy/authenticator-oidc`  | redirect    | OpenID Connect, code flow with PKCE, asymmetric ID-token algorithms only.            |

| `@mempengy/authenticator-oauth2` | redirect | Plain OAuth 2.0 providers with no ID token (GitHub-style). Code flow with PKCE; identity is read from `userInfoUrl`. |
| `@mempengy/authenticator-saml` | redirect | SAML 2.0 (HTTP-Redirect out, HTTP-POST back), built on `@node-saml/node-saml`. |

### OAuth 2.0

```yaml
authenticators:
  github:
    module: '@mempengy/authenticator-oauth2'
    displayName: GitHub
    options:
      authorizationUrl: https://github.com/login/oauth/authorize
      tokenUrl: https://github.com/login/oauth/access_token
      userInfoUrl: https://api.github.com/user
      clientId: abc
      clientSecret: { env: GITHUB_SECRET }
      scopes: [read:user]
      subjectClaim: id # a stable ID, never a login name or an email
      nameClaim: name
      userInfoHeaders: { user-agent: pengy-hub }
```

Without an ID token the only proof of identity is the user info answer fetched with the token the Hub just obtained, so it is only used over https. Groups come from `groupsClaim` in that document if the provider has one.

### SAML

```yaml
authenticators:
  corp-saml:
    module: '@mempengy/authenticator-saml'
    displayName: Corporate login
    options:
      entryPoint: https://idp.example.com/sso
      idpIssuer: https://idp.example.com/entity
      idpCert: { env: IDP_CERT } # PEM; a list lets the provider roll its key
      groupsAttribute: groups
```

Give your identity provider the metadata at `${publicUrl}/auth/corp-saml/metadata` (entity ID is that address unless `entityId` is set; the assertion consumer address is `${publicUrl}/auth/corp-saml/callback`). The assertion must be signed, addressed to the entity ID, from `idpIssuer`, and answer a request this Hub made (`InResponseTo`); an assertion ID is accepted once. Only sign-ins started at the Hub work, not provider-initiated ones. A SAML session cannot be refreshed and ends after `sessionSeconds` (default 8 hours). Single logout is not supported; logout ends the Hub session only.

The request and assertion memory is kept in the server process, so run one Hub instance per SAML authenticator until a shared store is added.

## Failure handling

Failures are `denied`, `invalid`, `unavailable`, `expired`, plus the Hub's own `throttled`, `attribute` and `unknown`. Throttling is per client address and per username (5 failures in 15 minutes). A module that crashes is logged by class name only. An unknown user and a wrong password fail identically. If a module is unavailable during refresh, the session stays until `maxClaimAgeSeconds`; a different subject or an invalid attribute ends it.

## Writing a module

Use `checkAuthenticatorConformance` from `@mempengy/hub-sdk/testing` against your module with fixtures for valid, wrong, tampered, expired and wrong-audience cases.

## Desktop

Desktop connects to a Hub with the same browser sign-in as the web app: it opens the Hub in the system browser with a loopback callback and a PKCE challenge, the Hub sends the user through `/auth/login` (the page to return to is carried in `returnTo`, which must be a path on the Hub), and the web app then hands a one-time pairing code back to the loopback address. The code is bound to the signed-in user, so Desktop acts as that user. Desktop never sees the user's password or the identity provider's tokens.

## User display names

The signed-in user's display name appears in the cloud interface and suggests an initial name during setup. It is distinct from the sign-in button's `displayName` and from the editable profile name. OIDC accepts `options.nameClaim` (default `name`, dotted paths supported); OAuth2 accepts `options.nameClaim` (default `name`); SAML accepts `options.nameAttribute` (default `displayName`). The token authenticator accepts `options.name`, defaulting to its subject. Custom authenticators return the optional `name` in `AuthResult`. Missing or invalid names leave the suggestion empty. Changes to an identity provider name do not overwrite a saved profile name.

The cloud account footer shows the session's email, or the mapped `attributes.username`, or the Hub user ID, in that order. OIDC reads the `email` claim; OAuth2 and SAML accept `emailClaim` and `emailAttribute`, respectively. A custom authenticator returns `email` and claims in `AuthResult`; `attributes.username` selects a claim when a username is wanted. These public identity fields reach only the authenticated user's web or Desktop session, not other users, and invalid or overlong values are omitted. The server name remains in the account menu. Older servers that provide only a display name retain the server subtitle.
