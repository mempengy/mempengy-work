import { browserContract } from '../shared';
import { contribClient } from '../../../src/feature-api/renderer';

/** The window's calls to the in-app browser, which its feature answers. */
export const browserApi = contribClient(browserContract);
