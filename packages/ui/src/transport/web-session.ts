import { signal } from '@preact/signals-react';
import type { WebBootstrap } from '@mempengy/shared/transport';

/** Non-null only when running inside a web browser served by `mempengy-server` / Hub. */
export const webSession = signal<WebBootstrap | null>(null);

let activeClose: (() => void) | null = null;

export function setWebSession(bootstrap: WebBootstrap | null, closeTransport?: () => void) {
  webSession.value = bootstrap;
  activeClose = closeTransport ?? null;
}

/** Exchanges an access token for an HttpOnly browser session cookie. */
export async function loginWithToken(token: string, baseUrl = ''): Promise<{ ok: boolean; error?: string }> {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: token.trim() })
  });

  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };

    return { ok: false, error: body.error };
  }

  return { ok: true };
}

/** Requests a single-use code, hands it to the installed Desktop app, and returns the redirect URL. */
export async function openInDesktop(): Promise<string> {
  const parameters = new URLSearchParams(window.location.search);
  const callback = parameters.get('desktopCallback');
  const challenge = parameters.get('challenge');
  const state = parameters.get('state');
  const isDesktopRequest = !!callback && /^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(callback) && !!challenge && !!state;

  if (window.location.protocol !== 'https:' && !isDesktopRequest) {
    throw new Error('Open this cloud over HTTPS to connect the desktop app.');
  }

  const response = await fetch(isDesktopRequest ? `/api/pairing/code?challenge=${encodeURIComponent(challenge)}` : '/api/pairing/code', {
    method: 'POST',
    credentials: 'same-origin'
  });
  if (!response.ok) {
    throw new Error('Could not connect the desktop app.');
  }

  const result = (await response.json()) as { code?: unknown };
  if (typeof result.code !== 'string' || !result.code) {
    throw new Error('Could not connect the desktop app.');
  }

  const link = new URL(isDesktopRequest ? callback : 'mempengy://connect');
  if (isDesktopRequest) {
    link.searchParams.set('state', state);
  } else {
    link.searchParams.set('server', window.location.origin);
  }

  link.searchParams.set('code', result.code);
  const targetUrl = link.toString();
  if (isDesktopRequest) {
    window.history.replaceState(null, '', window.location.pathname);
  }

  window.location.href = targetUrl;

  return targetUrl;
}

/** Signs out of the current web server session and reloads to the sign-in screen. */
export async function signOutWebSession(): Promise<void> {
  let redirectUrl: string | undefined;
  try {
    const response = await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    const body = (await response.json().catch(() => ({}))) as { redirectUrl?: unknown };
    redirectUrl = typeof body.redirectUrl === 'string' && /^https?:\/\//.test(body.redirectUrl) ? body.redirectUrl : undefined;
  } finally {
    activeClose?.();
    activeClose = null;
    if (webSession.value) {
      webSession.value = { ...webSession.value, authenticated: false };
    }

    if (typeof window !== 'undefined') {
      // A single-logout address, when the identity provider has one.
      if (redirectUrl) {
        window.location.assign(redirectUrl);
      } else {
        window.location.reload();
      }
    }
  }
}
