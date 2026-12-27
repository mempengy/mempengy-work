# Stage 2: Desktop, remote servers, and managed models

Stage 2 covers Desktop connections to single-user servers. The project owner tested Stage 1. See [self-hosting](./self-hosting.md) for setup and [verification](#acceptance-and-verification) for the checks.

## Outcomes and order

1. Connect Desktop to one existing single-user server. Introduce stable place identities, encrypted host credentials, host-aware RPC, binary transfer, and events. Carry the place through project, thread, pane, and run state; a remote ID must never be interpreted as a local ID or an ID from another host. Preserve local-only behavior.
2. Add pairing and connection recovery: discover servers, confirm the target in Desktop, exchange short-lived single-use pairing codes over HTTPS, store revocable credentials in `safeStorage`, and isolate session expiry and connection failures by place. Support token servers first; implement system-browser PKCE for OAuth-capable hosts when an authenticator is available.
3. Add the searchable Place switcher, flat project list with location labels, cloud project target selector, connected-cloud summary, and place-specific sign-in prompts. Keep cloud chrome out of local-only Desktop. Use the shared animated UI primitives.
4. Implement the server-managed model catalog and model authorizers described below, then source-badged selection and optional in-memory BYOK. Route model calls through the server so credentials stay in the control plane.
5. Complete place-scoped connector management, HTTPS OAuth, the control-plane HTTP MCP gateway, and mid-turn reauthentication and resume. Keep local stdio connectors local and cloud connectors on their host.

Desktop stores connection metadata separately from encrypted credentials. The remote manager routes calls and events by place, and the server runs the models and HTTP MCP clients. For token servers the verified identity is the single server user. OAuth-capable hosts can advertise a desktop client in discovery. The authorizer receives OAuth attributes only when supplied by the host authenticator.

The server hosts MCP OAuth callbacks at `/oauth/connectors/callback`. The requesting client opens the sign-in page. When an HTTP tool receives a 401 and refresh requires interaction, the run waits up to five minutes for that connector. A successful sign-in retries the interrupted request. Cancelling the run or sign-in releases the wait.

## Server-managed model configuration

The administrator supplies a YAML file using `--providers <path>` or `PENGY_PROVIDERS_FILE`; the command-line option wins. With neither set, existing provider behavior is unchanged. Resolve relative module paths against the YAML file, load trusted modules at startup, and fail startup on an invalid file, missing module, duplicate ID, invalid endpoint, unsupported protocol, invalid header, or unresolved authorizer. Initial configuration changes require a restart. Never log resolved secret values or credentials.

```yaml
version: 1

modelAuthorizers:
  company:
    module: ./hooks/company-model-authorizer.mjs
    options:
      audience: https://models.example.org
    # OAuth credentials are supplied only when explicitly enabled.
    userCredentials:
      accessToken: true
      refreshToken: false

providers:
  - id: company-models
    name: Company models
    protocol: openai-compatible
    baseUrl: https://models.example.org/v1
    headers:
      X-Organization: research
      X-Proxy-Key:
        env: COMPANY_PROXY_KEY
    authorizer: company
    models:
      - id: research-assistant
        model: research-v1
        name: Research Assistant
        contextWindow: 128000
        capabilities:
          input: [text, image]
          tools: true
      - id: general-assistant
        model: general-v1
        name: General Assistant
        capabilities:
          input: [text]
          tools: true
```

The provider `id` and model `id` are stable identifiers scoped to this server; `model` is the upstream model name. Use the provider and model ID together internally and include the host identity in Desktop. Provider and model display names and declared capabilities are public catalog metadata. The administrator configures the endpoint and non-secret static headers; a header value may instead reference a named server environment variable, whose absence is a startup error. Never expose static header values or environment variables in the catalog. Authorizer options are server-side configuration and must likewise never be sent to clients.

Initially implement the OpenAI-compatible protocol, including streamed responses and tools. Define the configuration so additional protocols can be added explicitly; do not present Anthropic, Google, Bedrock, or other protocols as supported until their adapters and tests exist. An HTTPS endpoint is required except for explicit loopback HTTP development. Document reverse-proxy and self-hosting requirements. An omitted authorizer makes all models of that provider available to authenticated users of that server and uses only configured headers; this is appropriate for the current single-user server, not a substitute for Hub tenant authorization.

## Model authorizer contract

An authorizer is trusted administrator-installed server code. It decides model access and returns upstream credential headers. It owns all organization-specific logic, including token exchange; Mempengy does not perform token exchange on its behalf. A module exports a default factory receiving its configured `options`, and returns an `authorize` method. A call is made for a specific authenticated user, provider, and model:

```ts
interface ModelAuthorizer {
  authorize(input: {
    user: {
      id: string;
      name?: string;
      email?: string;
      claims: Readonly<Record<string, unknown>>;
      credentials?: { accessToken?: string; refreshToken?: string };
    };
    provider: { id: string; name: string };
    model: { id: string; upstreamModel: string; name: string };
    signal: AbortSignal;
  }): Promise<
    | { allowed: true; headers: Record<string, string>; cacheTtlSeconds: number }
    | { allowed: false; cacheTtlSeconds: number }
  >;
}
```

Only identity attributes supplied by the configured authenticator and verified by it are trusted. The stable user ID is namespaced by issuer/authenticator. Pass access and refresh tokens only when explicitly enabled for that authorizer and actually available; do not synthesize tokens. Administrators must understand that enabling refresh-token access grants the hook long-lived credentials. In the current token-authenticated single-user server, use a stable single-user identity with no invented email, claims, or OAuth credentials. Per-user OAuth attributes require a future authenticator; do not imply that the existing token server provides them.

For the model picker, authorize each configured model and return only allowed, secret-free metadata. Before every new upstream model request, evaluate the same authorization through the cache; never trust a client-supplied model ID or an earlier picker result. A deny hides the model and prevents direct invocation. Hook failure, timeout, malformed output, or missing required credentials fails closed and produces a redacted diagnostic. Distinguish a denied model from an integration failure without exposing the hook's secrets. If the authenticator can identify an expired session, return a typed sign-in-required result for that place.

## Caching and header handling

Cache allow decisions and returned headers, and optionally denials, in memory only. Key entries by authenticated identity including issuer, authorization/session generation, provider ID, model ID, and configuration generation; never share credentials across users or models. `cacheTtlSeconds` is a non-negative finite duration measured by the server after the hook completes: zero disables caching, and the server caps positive values at an administrator-configured maximum. The hook must choose a TTL no longer than the lifetime of its returned credentials or its acceptable policy-staleness window. Expired entries are never used for new requests, including on hook errors. Coalesce concurrent misses for the same key without mixing identities; bound cache size and hook execution time.

Clear affected entries on sign-out, session or identity changes, provider configuration change, and shutdown. With restart-only configuration, restart clears the entire cache. Changes to upstream group membership take effect when identity claims are refreshed and cached decisions expire; document this limit and keep the maximum TTL conservative. An already-started streaming request is not retroactively revoked; authorization is checked for each subsequent upstream request, including retries.

Merge configured headers and authorizer headers case-insensitively, with authorizer values taking precedence. Validate header names and values; reject hop-by-hop and transport-controlled headers such as `Host` and `Content-Length`. Do not follow redirects to a different origin with credentials. Never put credentials, tokens, raw hook results, or sensitive headers in logs, errors, telemetry, UI, or compute. Restrict debug request capture and error handling accordingly.

## Integration and BYOK

Adapt the existing `ProviderRegistry`, provider catalog, and chat-model construction to resolve the authenticated host user at request time. Existing model instances are cached, so do not embed a particular user's headers in a shared model instance. Model discovery and source badges expose only authorized metadata; local BYOK and server-managed models remain distinguishable. Preserve existing local provider behavior.

Optional Desktop BYOK requires host opt-in and uses TLS by default. For local testing, `PENGY_ALLOW_BYOK_HTTP=true` additionally permits plaintext HTTP, which Desktop restricts to loopback origins. The server keeps keys in memory. It is scoped to the authenticated user and relevant session, never persisted or placed in compute. On disconnect, expiry, or server restart, clear it; an affected run must pause or fail with a recoverable sign-in/reconnect explanation. After losing the key, reconnect it in the model picker and resend the message. Managed-provider authorization does not silently gain access to BYOK credentials.

## Acceptance and verification

- Two remote servers and local projects can operate independently, including duplicate upstream project or thread IDs, binary transfer, event reconnect, and one expired host session.
- Pairing codes expire, are single-use, are bound to the intended server, and cannot be replayed; Desktop never exposes saved host credentials to the renderer.
- At least 10 connected places remain searchable; project creation and connector menus use the selected place. Local-only Desktop has no cloud chrome.
- YAML validation, secret references, endpoint and header validation, model catalog metadata, and missing or invalid modules have automated tests. Exercise a real OpenAI-compatible streaming endpoint or test server with tools and usage handling.
- An authorizer can allow one user/model, deny another, produce user-specific headers, and implement its own token exchange. Test token opt-in, refresh-token opt-in, unavailable tokens, hook failures and timeout, direct invocation of hidden models, TTL expiry/cap/zero, cache isolation, concurrent calls, sign-out invalidation, restart, and redaction. Assert credentials never reach another user, renderer, logs, or compute.
- Verify server-managed versus BYOK source labels, in-memory BYOK cleanup and reconnect behavior, and no regression to local models.
- Verify connector OAuth and mid-turn reauthentication on the correct place, including expired sign-in and no repeated unrelated tool calls.
- Run the checks in `CLAUDE.md` and end-to-end desktop/server tests in an environment that permits local listeners. Record any existing lint failures separately and add none.
