import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { linkOfSocket, type RuntimeRegistry } from '@mempengy/core/workspace/remote';

/** A control plane that only accepts compute runtimes, on a free local port. */
export function startHub(registry: RuntimeRegistry): Promise<{ url: string; close: () => void }> {
  const server = createServer();
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', async (request, socket, head) => {
    const header = request.headers.authorization;
    const runtime = await registry.authenticate(header?.startsWith('Bearer ') ? header.slice(7) : undefined);
    if (request.url !== '/api/compute' || !runtime) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();

      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => registry.accept(runtime, linkOfSocket(ws)));
  });

  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => {
          wss.clients.forEach((client) => client.terminate());
          server.close();
        }
      });
    })
  );
}
