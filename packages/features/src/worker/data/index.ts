import type { FeatureData } from '@mempengy/feature-api/main';
import { createWorkerData, type WorkerDatabase } from './database';
import { migrations } from './migrations';
import { workerOperations, type WorkerData } from './operations';

export const workerData: FeatureData<WorkerDatabase, WorkerData> = { migrations, operations: workerOperations, implement: createWorkerData };
