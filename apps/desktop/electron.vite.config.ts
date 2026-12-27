import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import { readPathAliases, readWorkspacePackageNames, repositoryRoot } from '../../tools/build/aliases';
import { BUNDLED_IN_MAIN, bundledModelPackages } from '../../tools/build/bundling';
import { rendererPlugins, webRoot } from '../../tools/build/renderer';

/**
 * Run from the repository root (`electron-vite <command> --config apps/desktop/electron.vite.config.ts`, see the `dev`, `build` and
 * `preview` scripts): the output stays in `out/` there, where the root package.json (the manifest electron-builder packages) points.
 *
 * - main: `out/main/index.js` (the app) and `out/main/cli.js` (the headless CLI), sharing chunks under `out/main/chunks`.
 * - preload: `out/preload/index.cjs`.
 * - renderer: `out/renderer`, built from apps/web.
 * The headless server has its own build in apps/server, and the standalone web build is apps/web's own.
 */
const aliases = readPathAliases();

export default defineConfig({
  main: {
    plugins: [bundledModelPackages()],
    resolve: { alias: aliases },
    build: {
      // The workspace packages are source: the aliases above point at them, so they are bundled, never read from node_modules.
      externalizeDeps: { exclude: [...BUNDLED_IN_MAIN, ...readWorkspacePackageNames()] },
      rollupOptions: {
        input: {
          index: resolve(repositoryRoot, 'apps/desktop/src/index.ts'),
          cli: resolve(repositoryRoot, 'apps/cli/src/index.ts')
        }
      }
    }
  },
  // Sandboxed preloads must be CommonJS.
  preload: {
    resolve: { alias: aliases },
    build: {
      externalizeDeps: { exclude: readWorkspacePackageNames() },
      rollupOptions: {
        input: { index: resolve(repositoryRoot, 'apps/desktop/src/preload/index.ts') },
        output: { format: 'cjs', entryFileNames: '[name].cjs' }
      }
    }
  },
  renderer: {
    root: webRoot,
    build: { minify: true, outDir: resolve(repositoryRoot, 'out/renderer'), emptyOutDir: true, rollupOptions: { input: resolve(webRoot, 'index.html') } },
    resolve: { alias: aliases },
    plugins: rendererPlugins(),
    server: { port: 5173, host: '127.0.0.1' }
  }
});
