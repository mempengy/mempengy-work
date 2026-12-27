import type { BundledModules } from './loader';
import groupsPackage from '@mempengy/model-authorizer-groups/package.json' with { type: 'json' };
import tokenPackage from '@mempengy/authenticator-token/package.json' with { type: 'json' };
import oidcPackage from '@mempengy/authenticator-oidc/package.json' with { type: 'json' };

/**
 * Packages shipped inside the server, by name. A name here always wins over `modulesDir`. Each `load` is a literal dynamic import,
 * so the package is read only when an administrator names it in the configuration.
 */
export const bundledModules: BundledModules = {
  '@mempengy/model-authorizer-groups': { version: groupsPackage.version, load: () => import('@mempengy/model-authorizer-groups') },
  '@mempengy/authenticator-token': { version: tokenPackage.version, load: () => import('@mempengy/authenticator-token') },
  '@mempengy/authenticator-oidc': { version: oidcPackage.version, load: () => import('@mempengy/authenticator-oidc') }
};
