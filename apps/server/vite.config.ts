import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { readPathAliases, readWorkspacePackageNames, repositoryRoot } from '../../tools/build/aliases';
import { BUNDLED_IN_MAIN, bundledModelPackages } from '../../tools/build/bundling';

/**
 * The headless server: `apps/server/dist/index.js`, run with `node` (see `start:server`). The workspace packages are bundled in;
 * everything else in node_modules stays external, except what BUNDLED_IN_MAIN names. The web renderer is not part of it: the server
 * serves the directory given by `--static-dir` (apps/web/dist).
 */
export default defineConfig({
  root: resolve(repositoryRoot, 'apps/server'),
  resolve: { alias: readPathAliases() },
  plugins: [bundledModelPackages()],
  ssr: { noExternal: [...BUNDLED_IN_MAIN, ...readWorkspacePackageNames()] },
  build: {
    ssr: resolve(repositoryRoot, 'apps/server/src/index.ts'),
    outDir: resolve(repositoryRoot, 'apps/server/dist'),
    emptyOutDir: true,
    target: 'node22',
    rollupOptions: { output: { format: 'es', entryFileNames: 'index.js', chunkFileNames: 'chunks/[name]-[hash].js' } }
  }
});
