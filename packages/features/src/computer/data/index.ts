import type { FeatureData } from '@mempengy/feature-api/main';
import { createComputerData, type ComputerDatabase } from './database';
import { migrations } from './migrations';
import { computerOperations, type ComputerData } from './operations';

export const computerData: FeatureData<ComputerDatabase, ComputerData> = { migrations, operations: computerOperations, implement: createComputerData };
