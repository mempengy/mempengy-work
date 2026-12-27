/** Launches the built desktop app (`npm run build`) on its own data folder. */
import { _electron, type ElectronApplication } from '@playwright/test';
import { createRequire } from 'node:module';
import { repositoryRoot } from './paths';

const electronPath = createRequire(import.meta.url)('electron') as unknown as string;

export async function launchDesktop(userDataDir: string): Promise<ElectronApplication> {
  const isLinux = process.platform === 'linux';
  const desktop = await _electron.launch({
    executablePath: electronPath,
    // CI containers have no setuid sandbox helper.
    args: [...(isLinux ? ['--no-sandbox'] : []), repositoryRoot],
    env: { ...(process.env as Record<string, string>), PENGY_USER_DATA: userDataDir }
  });
  if (isLinux) {
    // Without a system keyring Electron refuses to store keys; the only key a test stores is the stub's.
    await desktop.evaluate(({ safeStorage }) => safeStorage.setUsePlainTextEncryption(true));
  }

  return desktop;
}
