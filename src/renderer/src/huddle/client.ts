import { huddleContract } from '../../../../contrib/huddle/common/ipc';
import { contribClient } from '../contrib-host/client';

/** The window's calls to the huddle's own handlers. */
export const huddleClient = contribClient(huddleContract);
