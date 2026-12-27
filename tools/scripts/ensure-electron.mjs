// Downloads the Electron binary when it is missing. npm can skip or cut off Electron's own postinstall (for example
// with --ignore-scripts, or a dropped download), which leaves `npm run dev` failing with "Electron uninstall".
// Runs from postinstall, predev and prepreview, so it does nothing once the binary is in place.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);

function findElectronDirectory() {
  try {
    return dirname(require.resolve('electron/package.json'));
  } catch {
    return null;
  }
}

function hasElectronBinary(electronDirectory) {
  const pathFile = join(electronDirectory, 'path.txt');
  if (!existsSync(pathFile)) {
    return false;
  }

  const binaryPath = readFileSync(pathFile, 'utf8').trim();

  return binaryPath !== '' && existsSync(join(electronDirectory, 'dist', binaryPath));
}

const electronDirectory = findElectronDirectory();
if (electronDirectory === null) {
  console.warn('[ensure-electron] The electron package is not installed. Run `npm install` first.');
  process.exit(0);
}

if (hasElectronBinary(electronDirectory)) {
  process.exit(0);
}

if (process.env.ELECTRON_SKIP_BINARY_DOWNLOAD) {
  console.warn('[ensure-electron] ELECTRON_SKIP_BINARY_DOWNLOAD is set, so the Electron binary is not downloaded.');
  process.exit(0);
}

console.log('[ensure-electron] The Electron binary is missing. Downloading it now.');
const installResult = spawnSync(process.execPath, [join(electronDirectory, 'install.js')], {
  cwd: electronDirectory,
  stdio: 'inherit'
});
if (installResult.status !== 0 || !hasElectronBinary(electronDirectory)) {
  console.error('[ensure-electron] Could not download the Electron binary. Check your network and run `npm run dev` again.');
  process.exit(installResult.status || 1);
}
