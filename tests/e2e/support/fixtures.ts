/**
 * The `test` every spec imports. A spec gets `app`, a window of the app in the mode its project names, already connected
 * to the model stub, and `stub`, which the spec scripts before it acts.
 */
import { chromium, expect, test as base, type Browser, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectStubModel } from './app-window';
import { connectDesktopToServer } from './cloud';
import { launchDesktop } from './desktop';
import { ModelStub } from './model-stub';
import { startServer } from './server';

export type Mode = 'web' | 'desktop-local' | 'desktop-cloud';

export interface AppUnderTest {
  mode: Mode;
  page: Page;
}

/** What has to be undone, run newest first. */
type Cleanups = (() => Promise<unknown>)[];

interface Launch {
  stub: ModelStub;
  browser: Browser;
  dataDir: (name: string) => string;
  cleanups: Cleanups;
  /** Records a window from here on. The trace and a last screenshot are kept only when the test does not pass. */
  record: (context: BrowserContext, page: Page) => Promise<void>;
}

async function openWeb({ stub, browser, dataDir, cleanups, record }: Launch): Promise<Page> {
  const server = await startServer(dataDir('server'));
  cleanups.push(server.stop);
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  cleanups.push(() => context.close());
  const page = await context.newPage();
  await record(context, page);
  await page.goto(`${server.url}/?token=${server.token}`);
  await connectStubModel(page, stub.url);

  return page;
}

async function openDesktopLocal({ stub, dataDir, cleanups, record }: Launch): Promise<Page> {
  const desktop = await launchDesktop(dataDir('desktop'));
  cleanups.push(() => desktop.close());
  const page = await desktop.firstWindow();
  await record(desktop.context(), page);
  await connectStubModel(page, stub.url);

  return page;
}

/** The model is connected on the server only, so a reply proves the chat ran there. */
async function openDesktopCloud(launch: Launch): Promise<Page> {
  const { stub, dataDir, cleanups, record } = launch;
  const server = await startServer(dataDir('server'));
  cleanups.push(server.stop);
  // Pairing signs in through the system browser; this stands in for it, and also sets the server up.
  const systemBrowser = await chromium.launch();
  cleanups.push(() => systemBrowser.close());
  const serverPage = await systemBrowser.newPage();
  await serverPage.goto(`${server.url}/?token=${server.token}`);
  await connectStubModel(serverPage, stub.url);

  const desktop = await launchDesktop(dataDir('desktop'));
  cleanups.push(() => desktop.close());
  const page = await desktop.firstWindow();
  await record(desktop.context(), page);
  await connectDesktopToServer({ desktop, page, serverPage, server });

  return page;
}

const OPENERS: Record<Mode, (launch: Launch) => Promise<Page>> = {
  web: openWeb,
  'desktop-local': openDesktopLocal,
  'desktop-cloud': openDesktopCloud
};

interface Recording {
  context: BrowserContext;
  page: Page;
  testInfo: TestInfo;
  stub: ModelStub;
  hasPassed: boolean;
}

async function saveRecording({ context, page, testInfo, stub, hasPassed }: Recording) {
  if (hasPassed) {
    await context.tracing.stop();

    return;
  }

  await context.tracing.stop({ path: testInfo.outputPath('trace.zip') });
  await testInfo.attach('screenshot', { body: await page.screenshot(), contentType: 'image/png' });
  await testInfo.attach('model requests', { body: JSON.stringify(stub.requests, null, 2), contentType: 'application/json' });
}

export const test = base.extend<{ mode: Mode; stub: ModelStub; app: AppUnderTest }>({
  mode: ['web', { option: true }],
  stub: async ({}, provide) => {
    const stub = new ModelStub();
    await stub.start();
    // The app asks a helper model to name each chat; no scenario is about that.
    stub.on({ name: 'chat title', match: (request) => request.lastText.startsWith('Write a title'), reply: { text: 'Test chat' } });
    await provide(stub);
    await stub.stop();
  },
  app: async ({ mode, stub, browser }, provide, testInfo) => {
    const scratch = mkdtempSync(join(tmpdir(), 'mempengy-e2e-'));
    const cleanups: Cleanups = [async () => rmSync(scratch, { recursive: true, force: true, maxRetries: 5 })];
    // Stays false when setup or the test throws, which `testInfo.status` does not yet say while setup is unwinding.
    let hasPassed = false;
    const record = async (context: BrowserContext, page: Page) => {
      await context.tracing.start({ screenshots: true, snapshots: true });
      cleanups.push(() => saveRecording({ context, page, testInfo, stub, hasPassed }));
    };

    try {
      const page = await OPENERS[mode]({ stub, browser, dataDir: (name) => join(scratch, name), cleanups, record });
      await provide({ mode, page });
      hasPassed = testInfo.status === testInfo.expectedStatus;
      if (hasPassed) {
        expect(
          stub.unmatched().map((request) => request.lastText),
          'model requests no stub rule answered'
        ).toEqual([]);
      }
    } finally {
      for (const cleanup of cleanups.reverse()) {
        await cleanup();
      }
    }
  }
});

export { expect };
