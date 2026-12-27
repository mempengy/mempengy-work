import { contribClient } from '../../../src/feature-api/renderer';
import { workerContract } from '../common/ipc';

export const workerClient = contribClient(workerContract);
