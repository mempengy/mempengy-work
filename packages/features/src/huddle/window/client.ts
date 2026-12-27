import { huddleContract } from '@mempengy/shared/features/huddle/common/ipc';
import { contribClient } from '@mempengy/feature-api/renderer';

/** The window's calls to the huddle's own handlers. */
export const huddleClient = contribClient(huddleContract);
