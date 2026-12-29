import type { FeatureData } from '@mempengy/feature-api/main';
import { createVisualsData, type VisualsDatabase } from './database';
import { migrations } from './migrations';
import { visualsOperations, type ShownData } from './operations';

export const visualsData: FeatureData<VisualsDatabase, ShownData> = { migrations, operations: visualsOperations, implement: createVisualsData };
