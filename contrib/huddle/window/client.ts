import { huddleContract } from '../common/ipc';
import { contribClient } from '../../../src/feature-api/renderer';

/** The window's calls to the huddle's own handlers. */
export const huddleClient = contribClient(huddleContract);
