// A compute runtime as its own process, so a test can kill it the way an operating system would.
import { startCompute } from '@mempengy/core/workspace/remote';

startCompute({
  hubUrl: process.env.TEST_HUB_URL ?? '',
  credential: process.env.TEST_CREDENTIAL ?? '',
  dataDir: process.env.TEST_DATA_DIR ?? ''
});
