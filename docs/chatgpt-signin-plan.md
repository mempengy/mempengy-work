# Sign in with ChatGPT (plan usage) — plan

Source: https://developers.openai.com/siwc/token-sharing-open-source (and its sub-pages: sign-in, profiles-and-sessions, models-and-inference, token-reference, preview-limitations).

Goal: a user clicks "Continue with ChatGPT" in Settings → Providers, signs in in their browser, and Pengy then runs agents on their ChatGPT plan. No API key.

Status: built and unit-tested (steps 1-6). Not yet tried against the real ChatGPT service. Settings UI uses the generic provider card. The usage popover (chat toolbar and Settings) links to the ChatGPT usage page through `ProviderMeta.usageUrl`; the meter shows a dashed "unknown" ring because ChatGPT reports no usage (`ProviderUsage.source: 'none'` plus a `note`), and a full red window appears after a plan-limit error until the next call goes through.

## What the guide says (the parts that shape the design)

- Browser flow only: Authorization Code + PKCE (S256) to `https://auth.openai.com/api/accounts/authorize`. No device flow.
- Redirect is a loopback listener at `http://127.0.0.1:<port>/auth/callback`. Must be `127.0.0.1` (not `localhost`). The port may change between sign-ins; scheme, host and path must match exactly, and the same URI goes into the token exchange.
- Dynamic registration happens through the authorize URL. First sign-in uses `client_id=dynamic_agent_client`, and the callback returns the issued `client_id` (`oaiapp_…`). That issued ID is what we store and use from then on (refresh, revoke, later sign-ins).
- Authorize parameters: `response_type=code`, `scope=openid profile email offline_access resource.invoke chatgpt.tokens.use.direct`, `resource=https://api.openai.com/v1`, fresh `state`, `nonce`, `code_challenge`, plus `ext_agent_host_id` (required), `agent_name_hint` (first registration only), `id_token_hint` (re-sign-in, skips account picker).
- `ext_agent_host_id`: opaque, one per install, persisted before the first sign-in. Use `urn:uuid:<uuidv4>`.
- Token endpoint: `POST https://auth.openai.com/api/accounts/oauth/token`, form-encoded, no client secret. Exchange sends `resource` too. Refresh sends `grant_type=refresh_token`, issued `client_id`, `refresh_token`, `resource`; omit `scope`.
- Access token lives 1 h. Refresh token lives 30 days and **rotates** on every refresh. Refreshes must be serialized.
- Must validate the ID token (JWKS signature, issuer `https://auth.openai.com`, audience = issued client_id, expiry, nonce). Identity = validated `sub`. Must check granted scope contains `chatgpt.tokens.use.direct`.
- Revocation: endpoint from `https://auth.openai.com/.well-known/openid-configuration` (`revocation_endpoint`); POST `token`, `token_type_hint=refresh_token`, `client_id`. If it cannot be confirmed, tell the user they can disconnect in ChatGPT settings.
- API use: base URL `https://api.openai.com/v1`, `Authorization: Bearer <access token>`. Not the ChatGPT backend-api.
  - Models: `GET /v1/models` returns `{ models: [...] }` (not `data[].id`). Keep `visibility == "list"`; `slug` is the model id, `display_name` the label.
  - Inference: `POST /v1/responses` with `store: false` and `stream: true` always. Success = `response.completed`. `response.failed`, `response.incomplete`, `error` and early stream end are failures. Usage-limit failures: `subscription_sharing_usage_limit_exceeded`, `subscription_sharing_usage_unavailable`.
  - Preview limits: no `system`-role items (use `instructions` or developer messages); omit `background, conversation, max_output_tokens, max_tool_calls, metadata, moderation, multi_agent, prompt, prompt_cache_retention, safety_identifier, temperature, top_logprobs, top_p, truncation, user, previous_response_id`; function/custom tools only (no hosted MCP, file search, code interpreter, image gen, computer use).
- UX rules: "Continue with ChatGPT" label, show the active account, link to https://chatgpt.com/settings/usage, keep one record per issued client_id + identity. Plus plans share one 5-hour limit across all apps.
- Scope: open-source / locally hosted apps only. Paid or remotely hosted apps need OpenAI's interest form.

Not read yet (read before building): `errors-and-recovery`, the "On your website" page (JWKS URL and ID-token validation), `ui-ux-guidelines`.

## How the existing code fits

- `src/main/agent/providers/auth/pkce.ts` already does loopback + PKCE, but it is OpenRouter-shaped: fixed `/callback` path, a static `clientId`, no extra authorize params, no `nonce`, no use of the callback's `client_id`, JSON or form exchange with no `resource`.
- `src/main/agent/providers/auth/manager.ts` (`ProviderAuthManager`) owns flow state and `finishAuth`, which stores an `oauth` credential and lists models.
- `src/main/agent/providers/registry.ts` `resolveApiKey` refreshes tokens, but only when `provider.deviceCodeFlow` is set, using `refreshAccessToken` (no `resource`, static client id). It keeps `refreshInflight` per provider (good: that is the serialization the guide asks for).
- `src/main/settings/secrets.ts` `ProviderCredential` oauth shape has no `clientId`, `idToken`, or subject.
- `src/main/agent/providers/openai.ts` is the API-key provider (`/v1/models` → `data[].id`, `initChatModel` with `modelProvider: 'openai'`). Its `meta.auth` has only `apiKey`.
- `ProviderAuthMethod` already has `{ kind: 'pkce' }`, and `provider-auth.tsx` renders it.

## Design

### 1. A separate provider: `openai-chatgpt` (label "ChatGPT")

Do not bolt this onto the `openai` API-key provider. Billing, model list shape, request restrictions, usage limits and credential lifetime all differ, and users may want both connected. New file `src/main/agent/providers/openai-chatgpt.ts`, registered in `registry.ts`, with `meta.auth: [{ kind: 'pkce', label: 'Continue with ChatGPT' }]`, `supportsUsageLimits: false` at first.

### 2. Generalize the PKCE flow instead of forking it

Extend `PkceFlowConfig` (all optional, so OpenRouter is untouched):

- `callbackPath` (default `/callback`; ChatGPT uses `/auth/callback`), and have `answerCallback` use it.
- `buildAuthorizeParams(context)`: returns extra params (`scope`, `resource`, `nonce`, `ext_agent_host_id`, `agent_name_hint` or `id_token_hint`). `context` carries the stored registration, if any.
- `clientId` may be a function of the stored registration: `dynamic_agent_client` on first sign-in, the issued ID after.
- `onCallback(params)`: lets the provider read the callback's `client_id` and reject a mismatch with the saved one.
- `exchangeExtraParams` (adds `resource`) and `validateTokens(tokens, attempt)`: runs ID-token validation (nonce, aud, iss, exp, JWKS) and the scope check; returns `account` (email) and `subject`.
- A `refresh` block (token URL, form encoding, `resource`, which stored client id to send), used by the registry instead of `deviceCodeFlow` only. Change the `needsRefresh` condition in `resolveApiKey` to "provider has a refresh config", keep the inflight map, and make sure the rotated refresh token is saved before the access token is returned. Loopback uses a random port, which the guide allows.

`OAuthTokenResult` and `ProviderCredential` (oauth) gain optional `clientId`, `idToken`, `subject`. `Settings.setCredential` already writes through the safeStorage cipher, so tokens stay encrypted at rest. Keep `hostId` in plain settings (it is not a credential) and create it on first use before the flow starts.

### 3. Inference

Preferred: LangChain `ChatOpenAI` with `useResponsesApi: true`, `configuration.baseURL = https://api.openai.com/v1`, `apiKey = access token`, `maxRetries: 0`, and a `fetch` wrapper that rewrites the request body to meet the preview rules:

- force `store:false`, `stream:true`;
- delete the forbidden fields listed above;
- convert any `system`-role input item into `instructions` (or `developer` role);
- never send `previous_response_id`.

Risk: LangChain may add fields or hosted tools we cannot see from here. **Spike first** (step 2 below). Fallback: a thin custom `BaseChatModel` that talks to `/v1/responses` directly with the Responses SSE stream. Also check that no agent tool is a provider-hosted tool (web search, etc.) when this provider is active; only function tools are allowed.

Map `response.failed` codes `subscription_sharing_usage_limit_exceeded` / `…_unavailable` to a clear message with the usage-settings link. Treat 401 as `ProviderError.rejected` so the existing needs-reauth path fires.

### 4. Models

Own `listModels`: `GET /v1/models`, read `models[]`, keep `visibility === 'list'`, `id = slug`, label = `display_name`. Refresh the list after sign-in (already done in `finishAuth`) and when the account changes. Context windows and modalities: default from the response if present, else conservative defaults.

### 5. Sign-out and account handling

Add `ProviderAuthManager.signOut(providerId)` hook for providers with a revoke config: fetch the discovery document (cache), POST revoke with retry/backoff on network or 5xx, then clear tokens. Keep `clientId` and `hostId` so the next sign-in reuses the registration with `id_token_hint`. If revocation could not be confirmed, show a notice naming ChatGPT settings. Hook it into the existing disconnect path in `src/main/provider-connections.ts`.

### 6. Renderer

- Settings → Providers card for "ChatGPT": button "Continue with ChatGPT", shows the signed-in email (already via `ProviderAuthStatus.account`), "Manage usage" link to https://chatgpt.com/settings/usage, and a note that Plus plans share a 5-hour limit with other apps.
- Reuse `provider-auth.tsx` pending/error states. Add copy under `themes/active` `copy.system.auth` / `copy.settings.providers` (no hard-coded strings; follow the theme copy pattern used there).
- Model picker: provider appears like others once connected.

### 7. Security

- Bind the loopback server to `127.0.0.1` only, keep the `state` check, and only accept the configured callback path.
- Never log authorize URLs that contain `id_token_hint`; `openAuthUrl` already requires https.
- Tokens never in URLs. Redact in any debug logging. `mask-secrets.ts` should cover the new token fields.
- Use a vetted JWT/JWKS library (check whether `jose` is already a transitive dependency before adding one) rather than hand-rolled signature checks.

### Spike result (offline, fake fetch)

Ran `ChatOpenAI` (`useResponsesApi: true`, `streaming: true`, `bindTools`) against a stub `fetch` and captured the request. It goes to `POST https://api.openai.com/v1/responses`. What it sends, against the preview rules:

- `store`: **not sent**, so the server default applies. The wrapper must add `store: false`.
- `stream: true`: sent. OK.
- `SystemMessage` becomes an input item `{type:"message", role:"system"}`: **rejected by the preview**. The wrapper must move system text to `instructions` (or a `developer` item).
- `temperature` and `max_output_tokens`: sent only when the model is constructed with them. **Forbidden**, so never set them for this provider, and strip them in the wrapper anyway.
- Function tools: sent as `{type:"function", name, parameters, strict:null}`. Allowed.
- `text: {}`: sent. Probably harmless, but check on the first live call.
- No `previous_response_id` unless the caller sets it.

Conclusion: the LangChain route works with a small body-rewriting `fetch` wrapper (add `store:false`, convert system items, delete the forbidden fields). No custom model needed unless the live call shows more. **Not verified against the real API**, since that needs a real ChatGPT token: the first live call (step 8) must confirm `text: {}`, `strict: null`, stream parsing, and the error events. Script: kept out of the repo (scratchpad only).

## Steps

1. Read the three unread guide pages (errors, JWKS validation, UI/UX). Confirm the eligibility question below.
2. ~~Spike~~ done offline (see above): use the wrapper. Live confirmation still needed.
3. Extend PKCE config and manager (callback path, extra params, client-id handling, validation hook); add ID-token validation; unit tests with a fake auth server in `tests/main/` (pattern: `device-auth.test.ts`).
4. Refresh with `resource`, issued client id, rotation and serialization in `registry.ts`; tests for rotation and for invalid_grant → needsReauth.
5. `openai-chatgpt` provider: models, chat model, error mapping; register it; tests in `tests/main/providers.test.ts` style.
6. Sign-out with revocation; wire into disconnect.
7. Renderer card, copy, usage link.
8. Manual run with a real ChatGPT account (see the testing-real-app note: separate `PENGY_USER_DATA`), then `npm run format`, `lint`, `typecheck`, `test`.

## Open questions

1. **Eligibility.** The guide is for open-source / locally hosted apps. The repo is MIT and the app runs locally, but if Pengy builds are distributed commercially or with a hosted backend, OpenAI's interest form applies. Confirm which applies before shipping.
2. Is a separate "ChatGPT" provider (recommended) acceptable, or should it be a second auth method on the existing OpenAI provider?
3. Which features lean on provider-hosted tools today (web search, etc.)? They will not work on this provider.
4. The guide's examples use `gpt-6.x` model slugs; rely on `/v1/models` at runtime and pick no default model in code.
