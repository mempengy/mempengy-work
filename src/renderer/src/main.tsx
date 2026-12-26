import { render } from 'preact';
import './index.css';
import { App } from './App';
import { startFeatures } from './contrib-host/registry';
import { rendererFeatures } from '../../../contrib/renderer';
import type { WebBootstrap } from '../../shared/transport';
import { createWebTransport } from './transport/web-transport';

async function bootstrap() {
  // When served by mempengy-server (no Electron preload), probe /api/bootstrap and install the HTTP/WS window.pengy shim.
  if (!window.pengy && typeof window !== 'undefined' && /^https?:$/.test(window.location.protocol)) {
    try {
      const response = await fetch('/api/bootstrap', { method: 'GET' });
      if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
        const boot = (await response.json()) as WebBootstrap;
        const token = new URLSearchParams(window.location.search).get('token') ?? undefined;
        window.pengy = createWebTransport({
          token,
          bootstrap: boot,
          onReconnect: () => {
            window.dispatchEvent(new CustomEvent('pengy:reconnected'));
          }
        });
      }
    } catch {
      // Static preview mode (dev/fakeBackend) continues without window.pengy.
    }
  }

  startFeatures(rendererFeatures);
  render(<App />, document.getElementById('app')!);
}

void bootstrap();
