import { createRoot, type Root } from 'react-dom/client';
import type { ReactNode } from 'react';
import '@mempengy/ui/index.css';
import { App } from '@mempengy/ui/App';
import { WebLoginGate } from '@mempengy/ui/components/WebLoginGate';
import { finishSplash } from '@mempengy/ui/splash';
import { startFeatures } from '@mempengy/ui/contrib-host/registry';
import { rendererFeatures } from '@mempengy/features/renderer';
import type { WebBootstrap } from '@mempengy/shared/transport';
import { loginWithToken, setWebSession } from '@mempengy/ui/transport/web-session';
import { announceLostConnection, announceRestoredConnection } from '@mempengy/ui/transport/connection-changes';
import { createWebTransport } from '@mempengy/ui/transport/web-transport';

let appRoot: Root | undefined;

function renderApp(element: ReactNode) {
  appRoot ??= createRoot(document.getElementById('app')!);
  appRoot.render(element);
}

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
      onReconnect: announceRestoredConnection,
      onDisconnect: announceLostConnection,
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
  renderApp(<App />);
}

/** Signs in with a `?token=` in the address, if there is one, and removes it from the address either way. */
async function adoptUrlToken(boot: WebBootstrap): Promise<void> {
  const urlToken = new URLSearchParams(window.location.search).get('token');
  if (!urlToken) {
    return;
  }

  if (boot.authenticated) {
    stripQueryToken();

    return;
  }

  const outcome = await loginWithToken(urlToken);
  if (outcome.ok) {
    boot.authenticated = true;
    stripQueryToken();
  }
}

async function bootstrap() {
  // When served by mempengy-server (no Electron preload), probe /api/bootstrap and establish a cookie session.
  if (!window.pengy && typeof window !== 'undefined' && /^https?:$/.test(window.location.protocol)) {
    try {
      const response = await fetch('/api/bootstrap', { method: 'GET', credentials: 'same-origin' });
      if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
        const boot = (await response.json()) as WebBootstrap;
        await adoptUrlToken(boot);

        if (!boot.authenticated && boot.host.auth === 'hub') {
          // A Hub signs in on its own pages, never in the app's.
          // The Hub's pages come back here afterwards, so a Desktop sign-in request in the address is not lost.
          const returnTo = `${window.location.pathname}${window.location.search}`;
          window.location.assign(returnTo === '/' ? '/auth/login' : `/auth/login?returnTo=${encodeURIComponent(returnTo)}`);

          return;
        }

        if (!boot.authenticated) {
          setWebSession(boot);
          renderApp(
            <WebLoginGate
              host={boot.host}
              onAuthenticated={() => {
                mountApp({ ...boot, authenticated: true });
              }}
            />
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
