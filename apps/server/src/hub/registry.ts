import { createModuleContext, createRedactingLogger, type ModuleLogger } from '@mempengy/hub-sdk/context';
import { ModuleLoadError } from '@mempengy/hub-sdk/errors';
import type { Authenticator, AuthenticatorContext, SharedCache } from '@mempengy/hub-sdk/authenticator';
import type { ServerAuth } from '../auth';
import { bundledModules } from '../modules/bundled';
import { loadModule, type BundledModules } from '../modules/loader';
import { resolveEnvironmentReferences, type HubConfig } from './config';
import { HubAuth, type HubAuthOptions, type LoadedAuthenticator } from './hub-auth';
import { InMemoryLoginStateStore, type LoginStateStore } from './login-state';
import { SecretBox } from './secret-box';
import { LoginThrottle } from './throttle';

const defaultLogger = createRedactingLogger((level, message, fields) => {
  console[level === 'debug' ? 'log' : level](`[hub] ${message}`, ...(fields ? [fields] : []));
});

export function callbackUrlFor(publicUrl: string, id: string): string {
  return `${publicUrl}/auth/${id}/callback`;
}

export interface CreateHubAuthOptions {
  config: HubConfig;
  auth: ServerAuth;
  /** Encrypts session secrets. Without one a random key is made, so sessions end at restart, which suits a single replica. */
  sessionKey?: string | Buffer;
  loginState?: LoginStateStore;
  /** Optional shared TTL cache factory (scoped per authenticator ID) for multi-replica deployments. */
  cacheFor?: (authenticatorId: string) => SharedCache;
  throttle?: LoginThrottle;
  bundled?: BundledModules;
  logger?: ModuleLogger;
  env?: NodeJS.ProcessEnv;
  identities?: HubAuthOptions['identities'];
}

function checkShape(id: string, instance: Authenticator): void {
  const isValid =
    instance &&
    typeof instance === 'object' &&
    ((instance.kind === 'redirect' && typeof instance.begin === 'function' && typeof instance.complete === 'function') ||
      (instance.kind === 'credentials' && typeof instance.verify === 'function' && Array.isArray(instance.fields) && instance.fields.length > 0));
  if (!isValid) {
    throw new Error(`Invalid authenticator ${id}`);
  }
}

/** Loads every configured authenticator and fails at startup, with a safe message, if one cannot be loaded. */
export async function createHubAuth(options: CreateHubAuthOptions): Promise<HubAuth> {
  const { config } = options;
  const logger = options.logger ?? defaultLogger;
  if (config.authenticators.length === 0) {
    throw new Error('The Hub configuration names no authenticators');
  }

  if (!config.publicUrl) {
    throw new Error('The Hub configuration needs publicUrl, so callback addresses can be built');
  }

  const loadedAuthenticators: LoadedAuthenticator[] = [];
  for (const entry of config.authenticators) {
    try {
      const loaded = await loadModule(entry.module, {
        kind: 'authenticator',
        configDir: config.configDir,
        modulesDir: config.modulesDir,
        bundled: options.bundled ?? bundledModules,
        allow: config.allow,
        logger
      });
      const context: AuthenticatorContext = {
        ...createModuleContext({ configDir: config.configDir, logger }),
        callbackUrl: callbackUrlFor(config.publicUrl, entry.id),
        ...(options.cacheFor ? { cache: options.cacheFor(entry.id) } : {})
      };
      const instance = await loaded.instantiate<Authenticator>(resolveEnvironmentReferences(entry.options, options.env), context);
      checkShape(entry.id, instance);
      loadedAuthenticators.push({ config: entry, instance });
    } catch (error) {
      // Only the loader's own messages are safe to log; a module's factory errors can contain credentials.
      logger.error('authenticator could not be loaded', {
        authenticator: entry.id,
        reason: error instanceof ModuleLoadError ? error.message : 'see the module'
      });
      throw new Error(`Could not load authenticator ${entry.id}`);
    }
  }

  return new HubAuth({
    authenticators: loadedAuthenticators,
    adminGroups: config.adminGroups,
    auth: options.auth,
    loginState: options.loginState ?? new InMemoryLoginStateStore(),
    box: options.sessionKey ? new SecretBox(options.sessionKey) : SecretBox.random(),
    throttle: options.throttle ?? new LoginThrottle(),
    logger,
    identities: options.identities
  });
}
