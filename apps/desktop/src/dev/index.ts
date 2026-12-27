// Developer-only entry points, chosen with PENGY_SPIKE. Nothing here runs in a normal launch.
import type { BrowserWindow } from 'electron';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppPaths } from '@mempengy/core/paths';
import type { MainFeature } from '@mempengy/core/contrib-host/types';

const kind = process.env['PENGY_SPIKE'];

/** A stand-alone check (the real model, a feature's own) that replaces the app. True when one ran. */
export async function runStandalone(paths: AppPaths, loadMainFeatures: () => Promise<readonly MainFeature[]>): Promise<boolean> {
  // Importing the feature checks loads the agent stack before the window can appear.
  if (!kind || kind === 'ipc') {
    return false;
  }

  if (kind === 'e2e') {
    const { runE2e } = await import('./e2e');
    await runE2e(paths, await loadMainFeatures());
  } else {
    // Any other name is a check a feature brings (`devChecks` in its main half).
    const mainFeatures = await loadMainFeatures();
    const check = mainFeatures.map((feature) => feature.devChecks?.[kind]).find((candidate) => candidate !== undefined);
    if (!check) {
      return false;
    }

    await check();
  }

  return true;
}

/** The IPC check runs the normal app in a throwaway data folder, and drives its window. */
export function isolatedRoot(): string | undefined {
  return kind === 'ipc' ? mkdtempSync(join(tmpdir(), 'pengy-ipc-')) : undefined;
}

export function attachToWindow(win: BrowserWindow) {
  if (kind === 'ipc') {
    void import('./ipc').then((ipcModule) => ipcModule.runIpcSpike(win));
  }
}
