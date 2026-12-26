import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { LocalBlobStore, openAppDatabase } from '../persistence';
import { createNodePlatform } from '../platform';
import { startHttpServer, type RpcHandler } from './http-server';

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);

  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main() {
  const port = Number(argValue('--port') ?? process.env['PORT'] ?? 47800);
  const host = argValue('--host') ?? process.env['HOST'] ?? '127.0.0.1';
  const dataDir = resolve(argValue('--data-dir') ?? process.env['PENGY_DATA_DIR'] ?? join(homedir(), '.mempengy-server'));
  const token = argValue('--token') ?? process.env['PENGY_SERVER_TOKEN'] ?? randomBytes(24).toString('hex');
  const staticDir = resolve(argValue('--static-dir') ?? join(process.cwd(), 'out/renderer'));

  mkdirSync(dataDir, { recursive: true });
  const db = await openAppDatabase(join(dataDir, 'app.sqlite'));
  const blobs = new LocalBlobStore(join(dataDir, 'blobs'));
  const { platform, events } = createNodePlatform({ appVersion: '0.1.0' });

  // Stage 0 server exposes discovery, bootstrap, health, blob streaming, and WebSocket events.
  // Full core store/agent handler wiring replaces these stubs once Chunk 0.1 store migration lands.
  const handlers: Record<string, RpcHandler> = {
    'server:ping': () => ({ ok: true, surface: platform.surface, version: platform.appVersion })
  };

  const running = await startHttpServer(
    {
      token,
      handlers,
      events,
      blobs,
      staticDir: existsSync(staticDir) ? staticDir : undefined,
      host: {
        name: process.env['PENGY_SERVER_NAME'] ?? 'Mempengy Server',
        mode: 'server',
        auth: 'token',
        version: platform.appVersion,
        capabilities: ['livestreamBrowser']
      }
    },
    port,
    host
  );

  console.log(`[mempengy-server] Listening at ${running.url}`);
  console.log(`[mempengy-server] Data dir: ${dataDir}`);
  console.log(`[mempengy-server] Dev token: ${token}`);

  const stop = async () => {
    await running.close();
    await db.destroy();
    process.exit(0);
  };

  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
}

main().catch((err) => {
  console.error('[mempengy-server] Fatal error:', err);
  process.exit(1);
});
