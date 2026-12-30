import { ArrowRight, Check, Cloud, CircleAlert, ExternalLink, Loader2, Monitor } from 'lucide-react';
import { useState } from 'react';
import { openInDesktop, webSession } from '../transport/web-session';
import { Button } from './ui/button';
import { copy, theme } from '@mempengy/themes/active';

type PairingPhase = 'consent' | 'authorizing' | 'connected' | 'error';

/** Returns true when the browser URL contains a desktop OAuth pairing callback request. */
export function hasDesktopPairingRequest(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  return new URLSearchParams(window.location.search).has('desktopCallback');
}

function ConnectedView({
  hostName,
  launchUrl,
  onRelaunch,
  onDismiss
}: {
  hostName: string;
  launchUrl: string | null;
  onRelaunch: () => void;
  onDismiss: () => void;
}) {
  const words = copy.sidebar.footer.desktopPairing;

  return (
    <div className="space-y-5 text-center">
      <div className="mx-auto grid size-12 place-items-center rounded-full border bg-success/10 text-success">
        <Check size={22} />
      </div>
      <div className="space-y-1.5">
        <h1 className="text-base font-semibold tracking-tight">{words.connectedTitle}</h1>
        <p className="text-[13px] text-muted-foreground">{words.connectedHint(hostName)}</p>
      </div>
      <div className="space-y-2 pt-1">
        <Button className="w-full" onClick={onDismiss}>
          {words.continueInBrowser}
        </Button>
        {launchUrl && (
          <button type="button" className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline" onClick={onRelaunch}>
            {words.relaunch}
            <ExternalLink size={11} />
          </button>
        )}
      </div>
    </div>
  );
}

function ErrorView({ message, onRetry, onCancel }: { message: string | null; onRetry: () => void; onCancel: () => void }) {
  const words = copy.sidebar.footer.desktopPairing;

  return (
    <div className="space-y-5 text-center">
      <div className="mx-auto grid size-12 place-items-center rounded-full border bg-danger/10 text-danger">
        <CircleAlert size={22} />
      </div>
      <div className="space-y-1.5">
        <h1 className="text-base font-semibold tracking-tight">{words.errorTitle}</h1>
        <p className="text-[13px] text-muted-foreground">{message ?? words.errorHint}</p>
      </div>
      <div className="space-y-2 pt-1">
        <Button className="w-full" onClick={onRetry}>
          {words.tryAgain}
        </Button>
        <Button variant="outline" className="w-full" onClick={onCancel}>
          {words.continueInBrowser}
        </Button>
      </div>
    </div>
  );
}

function ConsentView({
  hostName,
  origin,
  isAuthorizing,
  onAuthorize,
  onCancel
}: {
  hostName: string;
  origin: string;
  isAuthorizing: boolean;
  onAuthorize: () => void;
  onCancel: () => void;
}) {
  const words = copy.sidebar.footer.desktopPairing;

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-center gap-3">
        <div className="grid size-11 place-items-center rounded-xl border bg-sidebar text-primary">
          <Cloud size={20} />
        </div>
        <ArrowRight size={18} className="text-muted-foreground" />
        <div className="grid size-11 place-items-center rounded-xl border bg-sidebar text-foreground">
          <Monitor size={20} />
        </div>
      </div>

      <div className="space-y-1.5 text-center">
        <h1 className="text-base font-semibold tracking-tight">{words.title}</h1>
        <p className="text-[13px] text-muted-foreground">{words.subtitle(theme.brand.shortName, hostName)}</p>
        <div className="inline-flex items-center gap-1.5 rounded-full border bg-sidebar px-2.5 py-0.5 text-xs text-muted-foreground">
          <span className="size-1.5 rounded-full bg-success" />
          <span className="truncate">{origin}</span>
        </div>
      </div>

      <div className="space-y-2.5 rounded-lg border bg-sidebar p-3.5">
        <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{words.permissionsHeading}</div>
        <ul className="space-y-2 text-xs text-foreground">
          <li className="flex items-start gap-2">
            <Check size={14} className="mt-0.5 shrink-0 text-success" />
            <span>{words.permissionProjects}</span>
          </li>
          <li className="flex items-start gap-2">
            <Check size={14} className="mt-0.5 shrink-0 text-success" />
            <span>{words.permissionModels}</span>
          </li>
          <li className="flex items-start gap-2">
            <Check size={14} className="mt-0.5 shrink-0 text-success" />
            <span>{words.permissionUpdates}</span>
          </li>
        </ul>
      </div>

      <div className="space-y-2">
        <Button className="w-full" disabled={isAuthorizing} onClick={onAuthorize}>
          {isAuthorizing ? (
            <>
              <Loader2 size={14} className="animate-spin" />
              {words.authorizing}
            </>
          ) : (
            <>
              {words.authorize}
              <ExternalLink size={13} />
            </>
          )}
        </Button>
        <Button variant="outline" className="w-full" disabled={isAuthorizing} onClick={onCancel}>
          {words.cancel}
        </Button>
      </div>

      <p className="text-center text-xs text-muted-foreground">{words.footnote}</p>
    </div>
  );
}

/** Dedicated full-page OAuth consent screen shown when authorizing Pengy Desktop from a cloud server. */
export function DesktopAuthorize({ onDismiss }: { onDismiss: () => void }) {
  const [phase, setPhase] = useState<PairingPhase>('consent');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [launchUrl, setLaunchUrl] = useState<string | null>(null);
  const session = webSession.value;
  const hostName = session?.host.name ?? window.location.host;
  const origin = window.location.origin;
  const words = copy.sidebar.footer.desktopPairing;

  const authorize = async () => {
    setPhase('authorizing');
    setErrorMessage(null);
    try {
      const targetUrl = await openInDesktop();
      setLaunchUrl(targetUrl);
      setPhase('connected');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : words.errorHint);
      setPhase('error');
    }
  };

  const relaunch = () => {
    if (launchUrl) {
      window.location.href = launchUrl;
    }
  };

  const cancel = () => {
    window.history.replaceState(null, '', window.location.pathname);
    onDismiss();
  };

  let content = (
    <ConsentView hostName={hostName} origin={origin} isAuthorizing={phase === 'authorizing'} onAuthorize={() => void authorize()} onCancel={cancel} />
  );
  if (phase === 'connected') {
    content = <ConnectedView hostName={hostName} launchUrl={launchUrl} onRelaunch={relaunch} onDismiss={onDismiss} />;
  } else if (phase === 'error') {
    content = <ErrorView message={errorMessage} onRetry={() => void authorize()} onCancel={cancel} />;
  }

  return (
    <main className="fixed inset-0 z-50 flex min-h-full items-center justify-center bg-background p-4">
      <div className="enter w-full max-w-md rounded-xl border bg-card p-6 shadow-popover">{content}</div>
    </main>
  );
}
