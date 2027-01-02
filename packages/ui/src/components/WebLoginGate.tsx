import { useState, type FormEvent } from 'react';
import type { WebHostInfo } from '@mempengy/shared/transport';
import { copy } from '@mempengy/themes/active';
import { Mark } from '@mempengy/themes/active-visuals';
import { loginWithToken } from '../transport/web-session';
import { Button } from './ui/button';

export function WebLoginGate({ host, onAuthenticated }: { host: WebHostInfo; onAuthenticated: () => void }) {
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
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
    <div className="grid min-h-screen place-items-center bg-background p-6 text-foreground">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-2xl border bg-card p-6 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-foreground">
            <Mark size={24} blink={false} />
          </div>
          <div className="min-w-0">
            <h1 className="truncate font-brand text-base font-semibold">{copy.sidebar.footer.webSignInTitle(host.name)}</h1>
            <p className="text-xs text-muted-foreground">{copy.sidebar.footer.webSignInHint}</p>
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-muted-foreground" htmlFor="pengy-access-code">
            {copy.sidebar.footer.accessCodeLabel}
          </label>
          <input
            id="pengy-access-code"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={token}
            onChange={(event) => setToken((event.currentTarget as HTMLInputElement).value)}
            placeholder={copy.sidebar.footer.accessCodePlaceholder}
            className="w-full rounded-lg border bg-background px-3 py-2 text-sm text-foreground outline-none focus:ring-2 focus:ring-ring"
          />
        </div>

        {failure && <p className="text-xs text-destructive">{failure}</p>}

        <Button type="submit" className="w-full" disabled={busy || !token.trim()}>
          {busy ? copy.sidebar.footer.signingIn : copy.sidebar.footer.signIn}
        </Button>
      </form>
    </div>
  );
}
