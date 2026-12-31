import type { ModuleContext } from './context.js';

/** The verified identity available to an administrator-installed model authorizer. */
export interface ModelAuthorizerUser {
  issuer: string;
  id: string;
  sessionGeneration: string;
  name?: string;
  email?: string;
  /** Groups from the authenticator, when the server knows them. */
  groups?: string[];
  /** Named, validated attributes from the authenticator, when the server knows them. */
  attributes?: Record<string, string | number>;
  claims: Readonly<Record<string, unknown>>;
  credentials?: { accessToken?: string; refreshToken?: string };
}

export interface ModelAuthorizationInput {
  user: ModelAuthorizerUser;
  provider: { id: string; name: string };
  model: { id: string; upstreamModel: string; name: string };
  signal: AbortSignal;
}

export type ModelAuthorization = { allowed: true; headers: Record<string, string>; cacheTtlSeconds: number } | { allowed: false; cacheTtlSeconds: number };

export interface ModelAuthorizer {
  /** Present on current modules. A module with none is treated as version 1. */
  readonly apiVersion?: 1;
  authorize(input: ModelAuthorizationInput): Promise<ModelAuthorization>;
}

/** Older modules take only `options` and ignore `context`. */
export type ModelAuthorizerFactory = (options: unknown, context: ModuleContext) => ModelAuthorizer | Promise<ModelAuthorizer>;

/** Headers a model authorizer may never set, because the transport owns them. */
export const forbiddenModelHeaders: ReadonlySet<string> = new Set([
  'connection',
  'content-length',
  'host',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade'
]);

/** Validate and normalize headers before they are applied to an upstream request. */
export function validateModelHeaders(values: Record<string, string>): Record<string, string> {
  const headers = new Headers();
  for (const [name, value] of Object.entries(values)) {
    if (typeof value !== 'string' || forbiddenModelHeaders.has(name.toLowerCase())) {
      throw new Error('Invalid provider header');
    }

    headers.set(name, value);
  }

  return Object.fromEntries(headers.entries());
}
