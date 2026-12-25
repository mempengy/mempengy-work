import { contribClient } from '../../../src/renderer/src/contrib-host/client';
import { workerContract } from '../common/ipc';

export const workerClient = contribClient(workerContract);
