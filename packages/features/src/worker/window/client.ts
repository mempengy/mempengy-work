import { contribClient } from '@mempengy/feature-api/renderer';
import { workerContract } from '@mempengy/shared/features/worker/common/ipc';

export const workerClient = contribClient(workerContract);
