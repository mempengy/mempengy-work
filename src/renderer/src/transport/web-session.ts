import { signal } from '@preact/signals';
import type { WebBootstrap } from '../../../shared/transport';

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

/** Signs out of the current web server session and reloads to the sign-in screen. */
export async function signOutWebSession(): Promise<void> {
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } finally {
    activeClose?.();
    activeClose = null;
    if (webSession.value) {
      webSession.value = { ...webSession.value, authenticated: false };
    }

    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  }
}
