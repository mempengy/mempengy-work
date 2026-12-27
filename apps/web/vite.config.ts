import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { readPathAliases, repositoryRoot } from '../../tools/build/aliases';
import { rendererPlugins, webRoot } from '../../tools/build/renderer';

/** The standalone web renderer that the headless server serves: `apps/web/dist`. The desktop window builds the same app into `out/renderer`. */
export default defineConfig({
  root: webRoot,
  resolve: { alias: readPathAliases() },
  plugins: rendererPlugins(),
  build: { outDir: resolve(repositoryRoot, 'apps/web/dist'), emptyOutDir: true, minify: true },
  server: { port: 5173, host: '127.0.0.1' }
});
