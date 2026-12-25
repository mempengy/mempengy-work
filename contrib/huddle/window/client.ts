import { huddleContract } from '../common/ipc';
import { contribClient } from '../../../src/renderer/src/contrib-host/client';

/** The window's calls to the huddle's own handlers. */
export const huddleClient = contribClient(huddleContract);
