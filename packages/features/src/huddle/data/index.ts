import type { FeatureData } from '@mempengy/feature-api/main';
import { createHuddleData, type HuddleDatabase } from './database';
import { migrations } from './migrations';
import { huddleOperations, type HuddleData } from './operations';

export const huddleData: FeatureData<HuddleDatabase, HuddleData> = { migrations, operations: huddleOperations, implement: createHuddleData };
