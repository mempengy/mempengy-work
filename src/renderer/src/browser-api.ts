import { browserContract } from '../../../contrib/shared';
import { contribClient } from './contrib-host/client';

/** The window's calls to the in-app browser, which its feature answers. */
export const browserApi = contribClient(browserContract);
