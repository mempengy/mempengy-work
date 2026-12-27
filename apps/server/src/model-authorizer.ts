import { validateModelHeaders } from '@mempengy/hub-sdk/model-authorizer';
import type { ModelAuthorization, ModelAuthorizationInput, ModelAuthorizer } from '@mempengy/hub-sdk/model-authorizer';

// The contract lives in the SDK; these re-exports keep Stage 2 imports working.
export { validateModelHeaders } from '@mempengy/hub-sdk/model-authorizer';
export type { ModelAuthorization, ModelAuthorizationInput, ModelAuthorizer, ModelAuthorizerUser } from '@mempengy/hub-sdk/model-authorizer';

interface CacheEntry {
  result: ModelAuthorization;
  expiresAt: number;
}

/** Caches decisions per identity and model; errors and expired decisions never grant access. */
export class ModelAuthorizationCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<ModelAuthorization>>();
  private generation = 0;

  constructor(
    private readonly authorizer: ModelAuthorizer,
    private readonly options: { maxTtlSeconds: number; timeoutMs: number; maxEntries: number; now?: () => number }
  ) {}

  clear(): void {
    this.generation++;
    this.entries.clear();
    this.inflight.clear();
  }

  async authorize(input: Omit<ModelAuthorizationInput, 'signal'>): Promise<ModelAuthorization> {
    const key = JSON.stringify([input.user.issuer, input.user.id, input.user.sessionGeneration, input.provider.id, input.model.id]);
    const now = this.options.now ?? Date.now;
    const cached = this.entries.get(key);
    if (cached && cached.expiresAt > now()) {
      return structuredClone(cached.result);
    }

    this.entries.delete(key);
    let task = this.inflight.get(key);
    if (!task) {
      const generation = this.generation;
      task = this.call(input).then((result) => {
        if (generation !== this.generation) {
          throw new Error('Model authorization expired');
        }

        const ttl = Math.min(result.cacheTtlSeconds, this.options.maxTtlSeconds);
        if (ttl > 0 && this.options.maxEntries > 0) {
          if (this.entries.size >= this.options.maxEntries) {
            const oldest = this.entries.keys().next().value;
            if (oldest !== undefined) {
              this.entries.delete(oldest);
            }
          }

          this.entries.set(key, { result, expiresAt: now() + ttl * 1000 });
        }

        return result;
      });
      this.inflight.set(key, task);
      void task
        .finally(() => {
          if (this.inflight.get(key) === task) {
            this.inflight.delete(key);
          }
        })
        .catch(() => undefined);
    }

    return structuredClone(await task);
  }

  private async call(input: Omit<ModelAuthorizationInput, 'signal'>): Promise<ModelAuthorization> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('Model authorizer timed out'));
        }, this.options.timeoutMs);
      });
      const result = await Promise.race([this.authorizer.authorize({ ...input, signal: controller.signal }), timeout]);
      if (!result || typeof result.allowed !== 'boolean' || !Number.isFinite(result.cacheTtlSeconds) || result.cacheTtlSeconds < 0) {
        throw new Error('Invalid model authorization');
      }

      if (!result.allowed) {
        return { allowed: false, cacheTtlSeconds: result.cacheTtlSeconds };
      }

      if (!result.headers || typeof result.headers !== 'object' || Array.isArray(result.headers)) {
        throw new Error('Invalid model authorization');
      }

      return { allowed: true, headers: validateModelHeaders(result.headers), cacheTtlSeconds: result.cacheTtlSeconds };
    } catch {
      // Hook errors can contain credentials and must not be forwarded to clients or logs.
      throw new Error('Model authorization failed');
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }
}
