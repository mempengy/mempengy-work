import { render } from 'preact';
import './index.css';
import { App } from './App';
import { WebLoginGate } from './components/WebLoginGate';
import { finishSplash } from './splash';
import { startFeatures } from './contrib-host/registry';
import { rendererFeatures } from '../../../contrib/renderer';
import type { WebBootstrap } from '../../shared/transport';
import { loginWithToken, setWebSession } from './transport/web-session';
import { createWebTransport } from './transport/web-transport';

function stripQueryToken() {
  const clean = new URL(window.location.href);
  if (!clean.searchParams.has('token')) {
    return;
  }

  clean.searchParams.delete('token');
  window.history.replaceState(null, '', `${clean.pathname}${clean.search}${clean.hash}`);
}

function mountApp(boot?: WebBootstrap) {
  if (boot && !window.pengy) {
    const transport = createWebTransport({
      bootstrap: boot,
      onReconnect: () => {
        window.dispatchEvent(new CustomEvent('pengy:reconnected'));
      },
      onUnauthorized: () => {
        setWebSession(null);
        window.location.reload();
      }
    });
    transport.on('app:openExternal', (url) => {
      if (/^https?:\/\//.test(url)) {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    });
    window.pengy = transport;
    setWebSession(boot, transport.close);
  }

  startFeatures(rendererFeatures);
  render(<App />, document.getElementById('app')!);
}

async function bootstrap() {
  // When served by mempengy-server (no Electron preload), probe /api/bootstrap and establish a cookie session.
  if (!window.pengy && typeof window !== 'undefined' && /^https?:$/.test(window.location.protocol)) {
    try {
      const response = await fetch('/api/bootstrap', { method: 'GET', credentials: 'same-origin' });
      if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
        const boot = (await response.json()) as WebBootstrap;
        const urlToken = new URLSearchParams(window.location.search).get('token');

        if (!boot.authenticated && urlToken) {
          const outcome = await loginWithToken(urlToken);
          if (outcome.ok) {
            boot.authenticated = true;
            stripQueryToken();
          }
        } else if (boot.authenticated && urlToken) {
          stripQueryToken();
        }

        if (!boot.authenticated) {
          setWebSession(boot);
          render(
            <WebLoginGate
              host={boot.host}
              onAuthenticated={() => {
                mountApp({ ...boot, authenticated: true });
              }}
            />,
            document.getElementById('app')!
          );
          finishSplash(() => {});

          return;
        }

        mountApp(boot);

        return;
      }
    } catch {
      // Static preview mode (dev/fakeBackend) continues without window.pengy.
    }
  }

  mountApp();
}

void bootstrap();
