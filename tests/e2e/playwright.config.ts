import { defineConfig } from '@playwright/test';
import type { Mode } from './support/fixtures';

const isCi = Boolean(process.env.CI);

export default defineConfig<{ mode: Mode }>({
  testDir: '.',
  outputDir: '../../test-results',
  fullyParallel: true,
  workers: isCi ? 2 : undefined,
  forbidOnly: isCi,
  // No retries: with a scripted model, a test that only sometimes passes is a bug to look at.
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: isCi ? [['list'], ['html', { open: 'never', outputFolder: '../../playwright-report' }]] : 'list',
  projects: [
    { name: 'web', use: { mode: 'web' } },
    { name: 'desktop-local', use: { mode: 'desktop-local' } },
    { name: 'desktop-cloud', use: { mode: 'desktop-cloud' } }
  ]
});
