import { Check, Copy, ExternalLink, Globe, KeyRound, Loader2 } from 'lucide-preact';
import type { RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ProviderAuthMethod, ProviderAuthState, ProviderMeta } from '../../../../shared/ipc';
import { useProviders } from '../../state/providers';
import { Alert } from '../ui/alert';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs';
import { escapeOnly } from './shared';
import { copy } from '../../../../themes/active';
import { renderSurface } from '../../surface';

function openAuthPage(openProviderAuthUrl: (id: string) => Promise<void>, providerId: string, uri?: string) {
  if (renderSurface() === 'web' && uri && /^https?:\/\//.test(uri)) {
    window.open(uri, '_blank', 'noopener,noreferrer');

    return;
  }

  void openProviderAuthUrl(providerId);
}

/** Signing in to one provider: a browser sign-in, an API key, or a choice between them. */

type Kind = ProviderAuthMethod['kind'];

const isBrowserAuth = (kind: Kind) => kind === 'deviceCode' || kind === 'pkce';

const methodTabLabel = (kind: Kind) => {
  if (isBrowserAuth(kind)) {
    return copy.settings.providers.method.browser;
  }

  return kind === 'apiKey' ? copy.settings.providers.method.key : copy.settings.providers.method.server;
};

const methodTabIcon = (kind: Kind) => {
  if (isBrowserAuth(kind)) {
    return <Globe size={13} class="shrink-0" />;
  }

  return kind === 'apiKey' ? <KeyRound size={13} class="shrink-0" /> : null;
};

/** The one-time code to type at the provider, with a way to copy it and open the page. */
function DeviceCode({ providerId, code, uri }: { providerId: string; code: string; uri: string | undefined }) {
  const { openProviderAuthUrl } = useProviders();
  const [copied, setCopied] = useState(false);

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  return (
    <>
      <div class="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-background px-3 py-2.5 shadow-xs">
        <div class="grid gap-0.5">
          <span class="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">{copy.settings.providers.code}</span>
          <code class="font-mono text-base font-semibold leading-none tracking-[0.18em]">{code}</code>
        </div>
        <div class="flex items-center gap-1.5">
          <Button type="button" size="sm" variant="outline" class="h-8 px-2.5 text-xs" onClick={() => void copyCode()}>
            {copied ? <Check size={12} class="text-success" /> : <Copy size={12} />}
            {copied ? copy.common.copied : copy.common.copy}
          </Button>
          <Button type="button" size="sm" class="h-8 px-2.5 text-xs" onClick={() => openAuthPage(openProviderAuthUrl, providerId, uri)}>
            <ExternalLink size={12} />
            {copy.settings.providers.openBrowser}
          </Button>
        </div>
      </div>
      <p class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <span class="truncate">
          {copy.settings.providers.orVisit}
          <span class="font-mono text-foreground/80">{uri}</span>
          {copy.settings.providers.enterCode}
        </span>
      </p>
    </>
  );
}

/** A sign-in under way in the browser. */
function PendingSignIn({ providerId, state }: { providerId: string; state: Extract<ProviderAuthState, { status: 'pending' }> }) {
  const { cancelDeviceAuth, openProviderAuthUrl } = useProviders();

  return (
    <div class="enter-soft grid gap-3 rounded-lg border bg-muted/30 p-3">
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2 text-xs font-medium text-foreground">
          <Loader2 size={13} class="animate-spin text-primary" />
          <span>{copy.settings.providers.waiting}</span>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          class="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
          onClick={() => void cancelDeviceAuth(providerId)}
        >
          {copy.common.cancel}
        </Button>
      </div>
      {state.userCode ? (
        <DeviceCode providerId={providerId} code={state.userCode} uri={state.verificationUri} />
      ) : (
        <div class="flex items-center justify-between gap-2 rounded-md border bg-background px-3 py-2.5 shadow-xs">
          <span class="text-xs text-muted-foreground">{copy.settings.providers.completeTab}</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            class="h-8 shrink-0 px-2.5 text-xs"
            onClick={() => openAuthPage(openProviderAuthUrl, providerId, state.verificationUri)}
          >
            <ExternalLink size={12} />
            {copy.settings.providers.openBrowser}
          </Button>
        </div>
      )}
    </div>
  );
}

interface DeviceCodePanelProps {
  providerId: string;
  providerLabel?: string;
  state: ProviderAuthState | undefined;
  onStart: () => void;
  starting: boolean;
}

export function DeviceCodePanel({ providerId, providerLabel, state, onStart, starting }: DeviceCodePanelProps) {
  if (state?.status === 'pending') {
    return <PendingSignIn providerId={providerId} state={state} />;
  }

  return (
    <div class="enter-soft grid gap-2.5">
      {state?.status === 'error' && <Alert>{state.message}</Alert>}
      <div class="flex items-center justify-between gap-3 rounded-lg border bg-muted/25 px-3 py-2.5">
        <div class="flex min-w-0 items-center gap-2.5">
          <div class="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border bg-background text-muted-foreground">
            <Globe size={15} />
          </div>
          <div class="min-w-0">
            <div class="truncate text-xs font-medium text-foreground">{copy.settings.providers.signInTo(providerLabel)}</div>
            <div class="truncate text-[11px] text-muted-foreground">{copy.settings.providers.approve}</div>
          </div>
        </div>
        <Button type="button" size="sm" class="h-8 shrink-0 px-3 text-xs" disabled={starting} onClick={onStart}>
          {starting ? (
            <>
              <Loader2 size={12} class="animate-spin" />
              {copy.common.starting}
            </>
          ) : (
            <>
              {copy.common.continue}
              <ExternalLink size={12} />
            </>
          )}
        </Button>
      </div>
    </div>
  );
}

interface KeyFieldProps {
  provider: ProviderMeta;
  hint: string | undefined;
  inputRef: RefObject<HTMLInputElement | null>;
  secret: string;
  onSecret: (secret: string) => void;
  isBusy: boolean;
  onSubmit: () => void;
  onCancel?: () => void;
}

function KeyField({ provider, hint, inputRef, secret, onSecret, isBusy, onSubmit, onCancel }: KeyFieldProps) {
  return (
    <div class="enter-soft flex items-center gap-2 rounded-lg border bg-muted/25 p-2.5">
      <Input
        ref={inputRef}
        class="h-8 bg-background text-xs"
        type="password"
        autocomplete="off"
        spellcheck={false}
        placeholder={hint ? copy.settings.providers.keyHint(hint) : copy.settings.providers.method.key}
        aria-label={copy.settings.providers.keyFor(provider.label)}
        value={secret}
        onInput={(e) => onSecret((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onSubmit();
          } else if (onCancel) {
            escapeOnly(onCancel)(e);
          }
        }}
      />
      <Button type="button" size="sm" class="h-8 shrink-0 px-3 text-xs" disabled={!secret.trim() || isBusy} onClick={onSubmit}>
        {isBusy ? (
          <>
            <Loader2 size={12} class="animate-spin" />
            {copy.common.checking}
          </>
        ) : (
          copy.common.save
        )}
      </Button>
    </div>
  );
}

/** Which method is shown: the first, unless a browser sign-in is under way. */
function useChosenMethod(provider: ProviderMeta, isPending: boolean) {
  const [selectedKind, setSelectedKind] = useState<Kind>(provider.auth[0].kind);

  useEffect(() => {
    setSelectedKind(provider.auth[0].kind);
    // oxlint-disable-next-line react/exhaustive-deps -- reset the chosen method only when the provider changes, not when its list is rebuilt
  }, [provider.id]);

  useEffect(() => {
    if (isPending) {
      const browserMethod = provider.auth.find((method) => isBrowserAuth(method.kind));
      if (browserMethod) {
        setSelectedKind(browserMethod.kind);
      }
    }
  }, [isPending, provider.auth]);

  return [selectedKind, setSelectedKind] as const;
}

/** The key being typed and the sign-in being started. */
function useSignIn(providerId: string, onConnected: (() => void) | undefined) {
  const { saveKey, startDeviceAuth } = useProviders();
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => setSecret(''), [providerId]);

  const submitKey = async () => {
    if (!secret.trim() || busy) {
      return;
    }

    setBusy(true);
    const ok = await saveKey(providerId, secret);
    setBusy(false);
    if (ok) {
      setSecret('');
      onConnected?.();
    }
  };

  const beginDeviceAuth = async () => {
    if (busy) {
      return;
    }

    setBusy(true);
    await startDeviceAuth(providerId);
    setBusy(false);
  };

  return { secret, setSecret, busy, submitKey, beginDeviceAuth };
}

interface ProviderAuthPickerProps {
  provider: ProviderMeta;
  onConnected?: () => void;
  onCancel?: () => void;
  autoFocusKey?: boolean;
}

/**
 * Equal-weight auth selector reused in both Settings and Onboarding.
 * Renders a shadcn Tabs segmented control when a provider supports more than one method.
 */
export function ProviderAuthPicker({ provider, onConnected, onCancel, autoFocusKey = false }: ProviderAuthPickerProps) {
  const { providerAuthStates } = useProviders();
  const authState = providerAuthStates.value[provider.id];
  const pending = authState?.status === 'pending';
  const [selectedKind, setSelectedKind] = useChosenMethod(provider, pending);
  const { secret, setSecret, busy, submitKey, beginDeviceAuth } = useSignIn(provider.id, onConnected);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (autoFocusKey && selectedKind === 'apiKey') {
      input.current?.focus();
    }
  }, [autoFocusKey, selectedKind]);

  const renderMethod = (method: ProviderAuthMethod) => {
    if (isBrowserAuth(method.kind)) {
      return (
        <DeviceCodePanel providerId={provider.id} providerLabel={provider.label} state={authState} onStart={() => void beginDeviceAuth()} starting={busy} />
      );
    }

    if (method.kind !== 'apiKey') {
      return null;
    }

    return (
      <KeyField
        provider={provider}
        hint={method.hint}
        inputRef={input}
        secret={secret}
        onSecret={setSecret}
        isBusy={busy}
        onSubmit={() => void submitKey()}
        onCancel={onCancel}
      />
    );
  };

  if (provider.auth.length === 1) {
    return renderMethod(provider.auth[0]);
  }

  return (
    <Tabs value={selectedKind} onValueChange={(value: string) => setSelectedKind(value as Kind)} class="grid gap-2.5">
      <TabsList class="grid h-9 w-full p-1" style={{ gridTemplateColumns: `repeat(${provider.auth.length}, minmax(0, 1fr))` }}>
        {provider.auth.map((method) => (
          <TabsTrigger key={method.kind} value={method.kind} class="h-7 gap-1.5 text-xs" disabled={pending && !isBrowserAuth(method.kind)}>
            {methodTabIcon(method.kind)}
            {methodTabLabel(method.kind)}
          </TabsTrigger>
        ))}
      </TabsList>
      {provider.auth.map((method) => (
        <TabsContent key={method.kind} value={method.kind} class="mt-0">
          {renderMethod(method)}
        </TabsContent>
      ))}
    </Tabs>
  );
}
