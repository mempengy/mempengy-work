// Developer-only entry points, chosen with PENGY_SPIKE. Nothing here runs in a normal launch.
import { app, type BrowserWindow } from 'electron';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppPaths } from '../paths';

const kind = process.env['PENGY_SPIKE'];

/** A stand-alone check (real model, browser tabs...) that replaces the app. True when one ran. */
export async function runStandalone(paths: AppPaths): Promise<boolean> {
  if (kind === 'e2e') {
    await (await import('./e2e')).runE2e(paths);
  } else if (kind === 'browser-tabs') {
    await (await import('./browser-tabs')).runBrowserTabsSpike();
  } else if (kind === 'browser') {
    await (await import('./browser')).runBrowserSpike();
  } else {
    return false;
  }

  return true;
}

/** The IPC check runs the normal app in a throwaway data folder, and drives its window. */
export function isolatedRoot(): string | undefined {
  return kind === 'ipc' ? mkdtempSync(join(tmpdir(), 'pengy-ipc-')) : undefined;
}

export function attachToWindow(win: BrowserWindow) {
  if (kind === 'ipc') {
    void import('./ipc').then((m) => m.runIpcSpike(win));
  }
}
