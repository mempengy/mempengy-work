import type { FeatureManifest } from '../../feature-api/contract';

/** Any git server over HTTPS, signed in to with a user name and password. It has no API, so no review. */
export const plainGit: FeatureManifest = { id: 'plain-git' };
