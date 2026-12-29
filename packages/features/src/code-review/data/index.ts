import type { FeatureData } from '@mempengy/feature-api/main';
import type { CodeReviewDatabase } from './database';
import { createCodeReviewData } from './implementation';
import { migrations } from './migrations';
import { codeReviewOperations, type CodeReviewData } from './operations';

export const codeReviewData: FeatureData<CodeReviewDatabase, CodeReviewData> = {
  migrations,
  operations: codeReviewOperations,
  implement: createCodeReviewData
};
