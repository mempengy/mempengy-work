import { useState } from 'preact/hooks';
import type { WebHostInfo } from '@mempengy/shared/transport';
import { copy } from '@mempengy/themes/active';
import { Mark } from '@mempengy/themes/active-visuals';
import { loginWithToken } from '../transport/web-session';
import { Button } from './ui/button';

export function WebLoginGate({ host, onAuthenticated }: { host: WebHostInfo; onAuthenticated: () => void }) {
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const submit = async (event: Event) => {
    event.preventDefault();
    const trimmed = token.trim();
    if (!trimmed || busy) {
      return;
    }

    setBusy(true);
    setFailure(null);
    try {
      const outcome = await loginWithToken(trimmed);
      if (!outcome.ok) {
        setFailure(copy.sidebar.footer.signInFailed);
        setBusy(false);

        return;
      }

      onAuthenticated();
    } catch {
      setFailure(copy.sidebar.footer.signInFailed);
      setBusy(false);
    }
  };

  return (
    <div class="grid min-h-screen place-items-center bg-background p-6 text-foreground">
      <form onSubmit={submit} class="w-full max-w-sm space-y-4 rounded-2xl border bg-card p-6 shadow-sm">
        <div class="flex items-center gap-3">
          <div class="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-foreground">
            <Mark size={24} blink={false} />
          </div>
          <div class="min-w-0">
            <h1 class="truncate font-brand text-base font-semibold">{copy.sidebar.footer.webSignInTitle(host.name)}</h1>
            <p class="text-xs text-muted-foreground">{copy.sidebar.footer.webSignInHint}</p>
          </div>
        </div>

        <div class="space-y-1.5">
          <label class="block text-xs font-medium text-muted-foreground" for="pengy-access-code">
            {copy.sidebar.footer.accessCodeLabel}
          </label>
          <input
            id="pengy-access-code"
            type="password"
            autocomplete="current-password"
            autoFocus
            value={token}
            onInput={(event) => setToken((event.currentTarget as HTMLInputElement).value)}
            placeholder={copy.sidebar.footer.accessCodePlaceholder}
            class="w-full rounded-lg border bg-background px-3 py-2 text-sm text-foreground outline-none focus:ring-2 focus:ring-ring"
          />
        </div>

        {failure && <p class="text-xs text-destructive">{failure}</p>}

        <Button type="submit" class="w-full" disabled={busy || !token.trim()}>
          {busy ? copy.sidebar.footer.signingIn : copy.sidebar.footer.signIn}
        </Button>
      </form>
    </div>
  );
}
