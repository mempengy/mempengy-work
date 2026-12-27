/** The module contract version this SDK describes. A module declares the version it was written for. */
export const apiVersion = 1;

/** Contract versions a server built with this SDK accepts. */
export const supportedApiVersions: readonly number[] = [apiVersion];

/** The three kinds of module a server can load. */
export type ModuleKind = 'authenticator' | 'provisioner' | 'model-authorizer';
