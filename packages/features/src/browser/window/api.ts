import { browserContract } from '@mempengy/shared/features/browser/shared';
import { contribClient } from '@mempengy/feature-api/renderer';

/** The window's calls to the in-app browser, which its feature answers. */
export const browserApi = contribClient(browserContract);
