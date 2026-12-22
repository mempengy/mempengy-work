import { Check, Copy, ExternalLink, Globe, KeyRound, Loader2, Plug, Plus, ShieldCheck } from 'lucide-preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ProviderAuthMethod, ProviderAuthState, ProviderMeta } from '../../../../shared/ipc';
import {
  addCustomProvider,
  cancelDeviceAuth,
  clearKey,
  connectOllama,
  openProviderAuthUrl,
  providerAuthStates,
  providerUsage,
  refreshProviderUsage,
  removeCustomProvider,
  saveKey,
  settings,
  startDeviceAuth,
  usageLoading
} from '@/state';
import { Alert } from '../ui/alert';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Separator } from '../ui/separator';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs';
import { UsageWindowRows } from '../usage-windows';
import { Card, ConfirmRemove, escapeOnly } from './shared';
import { copy } from '../../../../themes/active';

const isUrlOnly = (p: ProviderMeta) => p.auth.length === 1 && p.auth[0].kind === 'url';

const isBrowserAuth = (kind: ProviderAuthMethod['kind']) => kind === 'deviceCode' || kind === 'pkce';

const methodTabLabel = (kind: ProviderAuthMethod['kind']) =>
  isBrowserAuth(kind) ? copy.settings.providers.method.browser : kind === 'apiKey' ? copy.settings.providers.method.key : copy.settings.providers.method.server;

const methodTabIcon = (kind: ProviderAuthMethod['kind']) =>
  isBrowserAuth(kind) ? <Globe size={13} class="shrink-0" /> : kind === 'apiKey' ? <KeyRound size={13} class="shrink-0" /> : null;

export function DeviceCodePanel({
  providerId,
  providerLabel,
  state,
  onStart,
  starting
}: {
  providerId: string;
  providerLabel?: string;
  state: ProviderAuthState | undefined;
  onStart: () => void;
  starting: boolean;
}) {
  const [copied, setCopied] = useState(false);

  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  if (state?.status === 'pending') {
    const hasCode = !!state.userCode;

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
        {hasCode ? (
          <>
            <div class="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-background px-3 py-2.5 shadow-xs">
              <div class="grid gap-0.5">
                <span class="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">{copy.settings.providers.code}</span>
                <code class="font-mono text-base font-semibold leading-none tracking-[0.18em]">{state.userCode}</code>
              </div>
              <div class="flex items-center gap-1.5">
                <Button type="button" size="sm" variant="outline" class="h-8 px-2.5 text-xs" onClick={() => void copyCode(state.userCode!)}>
                  {copied ? <Check size={12} class="text-success" /> : <Copy size={12} />}
                  {copied ? copy.common.copied : copy.common.copy}
                </Button>
                <Button type="button" size="sm" class="h-8 px-2.5 text-xs" onClick={() => void openProviderAuthUrl(providerId)}>
                  <ExternalLink size={12} />
                  {copy.settings.providers.openBrowser}
                </Button>
              </div>
            </div>
            <p class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <span class="truncate">
                {copy.settings.providers.orVisit}
                <span class="font-mono text-foreground/80">{state.verificationUri}</span>
                {copy.settings.providers.enterCode}
              </span>
            </p>
          </>
        ) : (
          <div class="flex items-center justify-between gap-2 rounded-md border bg-background px-3 py-2.5 shadow-xs">
            <span class="text-xs text-muted-foreground">{copy.settings.providers.completeTab}</span>
            <Button type="button" size="sm" variant="outline" class="h-8 shrink-0 px-2.5 text-xs" onClick={() => void openProviderAuthUrl(providerId)}>
              <ExternalLink size={12} />
              {copy.settings.providers.openBrowser}
            </Button>
          </div>
        )}
      </div>
    );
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

/**
 * Equal-weight auth selector reused in both Settings and Onboarding.
 * Renders a shadcn Tabs segmented control when a provider supports more than one method.
 */
export function ProviderAuthPicker({
  provider: p,
  onConnected,
  onCancel,
  autoFocusKey = false
}: {
  provider: ProviderMeta;
  onConnected?: () => void;
  onCancel?: () => void;
  autoFocusKey?: boolean;
}) {
  const authState = providerAuthStates.value[p.id];
  const [selectedKind, setSelectedKind] = useState<ProviderAuthMethod['kind']>(p.auth[0].kind);
  const [val, setVal] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const pending = authState?.status === 'pending';

  useEffect(() => {
    setSelectedKind(p.auth[0].kind);
    setVal('');
  }, [p.id]);

  useEffect(() => {
    if (pending) {
      const browserMethod = p.auth.find((a) => isBrowserAuth(a.kind));
      if (browserMethod) {
        setSelectedKind(browserMethod.kind);
      }
    }
  }, [pending, p.auth]);

  useEffect(() => {
    if (autoFocusKey && selectedKind === 'apiKey') {
      input.current?.focus();
    }
  }, [autoFocusKey, selectedKind]);

  const submitKey = async () => {
    if (!val.trim() || busy) {
      return;
    }

    setBusy(true);
    const ok = await saveKey(p.id, val);
    setBusy(false);
    if (ok) {
      setVal('');
      onConnected?.();
    }
  };

  const beginDeviceAuth = async () => {
    if (busy) {
      return;
    }

    setBusy(true);
    await startDeviceAuth(p.id);
    setBusy(false);
  };

  const renderMethod = (method: ProviderAuthMethod) => {
    if (isBrowserAuth(method.kind)) {
      return <DeviceCodePanel providerId={p.id} providerLabel={p.label} state={authState} onStart={() => void beginDeviceAuth()} starting={busy} />;
    }

    if (method.kind === 'apiKey') {
      return (
        <div class="enter-soft flex items-center gap-2 rounded-lg border bg-muted/25 p-2.5">
          <Input
            ref={input}
            class="h-8 bg-background text-xs"
            type="password"
            autocomplete="off"
            spellcheck={false}
            placeholder={method.hint ? copy.settings.providers.keyHint(method.hint) : copy.settings.providers.method.key}
            aria-label={copy.settings.providers.keyFor(p.label)}
            value={val}
            onInput={(e) => setVal((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => (e.key === 'Enter' ? (e.preventDefault(), void submitKey()) : onCancel ? escapeOnly(onCancel)(e) : undefined)}
          />
          <Button type="button" size="sm" class="h-8 shrink-0 px-3 text-xs" disabled={!val.trim() || busy} onClick={() => void submitKey()}>
            {busy ? (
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

    return null;
  };

  if (p.auth.length === 1) {
    return renderMethod(p.auth[0]);
  }

  return (
    <Tabs value={selectedKind} onValueChange={(v: string) => setSelectedKind(v as ProviderAuthMethod['kind'])} class="grid gap-2.5">
      <TabsList class="grid h-9 w-full p-1" style={{ gridTemplateColumns: `repeat(${p.auth.length}, minmax(0, 1fr))` }}>
        {p.auth.map((method) => (
          <TabsTrigger key={method.kind} value={method.kind} class="h-7 gap-1.5 text-xs" disabled={pending && !isBrowserAuth(method.kind)}>
            {methodTabIcon(method.kind)}
            {methodTabLabel(method.kind)}
          </TabsTrigger>
        ))}
      </TabsList>
      {p.auth.map((method) => (
        <TabsContent key={method.kind} value={method.kind} class="mt-0">
          {renderMethod(method)}
        </TabsContent>
      ))}
    </Tabs>
  );
}

export function ProviderCard({ provider: p }: { provider: ProviderMeta }) {
  const s = settings.value!;
  const status = s.authStatus[p.id];
  const has = !!status?.connected || !!s.keys[p.id];
  const n = s.models.filter((m) => m.provider === p.id).length;
  const [open, setOpen] = useState(false);
  const authState = providerAuthStates.value[p.id];
  const multiAuth = p.auth.length > 1;

  useEffect(() => {
    if (authState?.status === 'pending') {
      setOpen(true);
    }

    if (authState?.status === 'authorized') {
      setOpen(false);
    }
  }, [authState?.status]);

  const usage = providerUsage.value[p.id];
  const loading = !!usageLoading.value[p.id] || !!usageLoading.value['__all__'];
  const showUsage = has && p.supportsUsageLimits;

  const statusContent = !has ? (
    <span>{copy.settings.providers.notConnected}</span>
  ) : status?.needsReauth ? (
    <span class="truncate text-warning">{copy.settings.providers.expired}</span>
  ) : (
    <>
      {status?.account && (
        <>
          <span class="min-w-0 truncate" title={status.account}>
            {status.account}
          </span>
          <span class="shrink-0">·</span>
        </>
      )}
      <span class="shrink-0">{copy.settings.providers.models(n)}</span>
    </>
  );

  const actionLabel = open
    ? copy.common.close
    : !has
      ? copy.common.connect
      : status?.needsReauth
        ? copy.settings.providers.reconnect
        : multiAuth
          ? copy.settings.providers.manage
          : copy.settings.providers.replaceKey;

  return (
    <Card
      avatar={p.mark}
      title={p.label}
      on={has && !status?.needsReauth}
      status={
        <span class="flex min-w-0 items-center gap-1.5">
          {statusContent}
          {has && status?.method === 'oauth' && <Badge variant={status.needsReauth ? 'warning' : 'muted'}>{copy.settings.providers.oauth}</Badge>}
          {has && status?.method === 'apiKey' && <Badge variant="muted">{copy.settings.providers.method.key}</Badge>}
        </span>
      }
      actions={
        <>
          <Button size="sm" variant={has && !status?.needsReauth ? 'ghost' : 'outline'} onClick={() => setOpen(!open)} aria-expanded={open}>
            {actionLabel}
          </Button>
          {has && <ConfirmRemove label={copy.settings.providers.disconnect(p.label)} onConfirm={() => void clearKey(p.id)} />}
        </>
      }
    >
      {(open || showUsage) && (
        <div class="grid gap-3">
          {open && <ProviderAuthPicker provider={p} autoFocusKey onConnected={() => setOpen(false)} onCancel={() => setOpen(false)} />}
          {open && showUsage && <Separator />}
          {showUsage && <UsageWindowRows usage={usage} loading={loading} onRefresh={() => void refreshProviderUsage(p.id, true)} />}
        </div>
      )}
    </Card>
  );
}

export function UrlProviderCard({ provider: p }: { provider: ProviderMeta }) {
  const s = settings.value!;
  const n = s.models.filter((m) => m.provider === p.id).length;
  const urlAuth = p.auth.find((a) => a.kind === 'url');
  const defaultUrl = urlAuth?.kind === 'url' ? urlAuth.defaultUrl : '';
  const urlLabel = urlAuth?.kind === 'url' ? (urlAuth.label ?? copy.settings.providers.address(p.label)) : copy.settings.providers.address(p.label);
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState(p.id === 'ollama' ? s.ollamaUrl : defaultUrl);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    const ok = await connectOllama(url);
    setBusy(false);
    if (ok) {
      setOpen(false);
    }
  };

  return (
    <Card
      avatar={p.mark}
      title={p.label}
      on={n > 0}
      status={
        <span class="flex items-center gap-1.5">
          <span>{n ? copy.settings.providers.models(n) : copy.settings.providers.notConnected}</span>
          {n > 0 && <Badge variant="muted">{copy.settings.providers.local}</Badge>}
        </span>
      }
      actions={
        <Button size="sm" variant={n ? 'ghost' : 'outline'} onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? copy.common.close : n ? copy.settings.providers.manage : copy.common.connect}
        </Button>
      }
    >
      {open && (
        <div class="enter-soft flex gap-2">
          <Input
            aria-label={urlLabel}
            value={url}
            spellcheck={false}
            onInput={(e) => setUrl((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => (e.key === 'Enter' ? go() : escapeOnly(() => setOpen(false))(e))}
          />
          <Button variant="outline" class="h-9 shrink-0" disabled={!url.trim() || busy} onClick={go}>
            {busy ? copy.common.checking : n ? copy.common.refresh : copy.common.connect}
          </Button>
        </div>
      )}
    </Card>
  );
}

export function CustomCard({ id }: { id: string }) {
  const s = settings.value!;
  const c = s.customProviders.find((x) => x.id === id)!;
  const n = s.models.filter((m) => m.provider === id).length;

  return (
    <Card
      avatar={<Plug size={18} />}
      title={c.name}
      on={!!s.keys[id] && n > 0}
      status={
        <span class="flex items-center gap-1.5">
          <span>{n ? copy.settings.providers.models(n) : s.keys[id] ? copy.settings.providers.noModels : copy.settings.providers.notConnected}</span>
          {s.keys[id] && <Badge variant="muted">{copy.settings.providers.method.key}</Badge>}
        </span>
      }
      actions={<ConfirmRemove label={copy.settings.providers.remove(c.name)} onConfirm={() => void removeCustomProvider(id)} />}
    >
      <p class="font-mono text-[11px] text-muted-foreground">{c.baseUrl}</p>
    </Card>
  );
}

export function AddCustomProvider() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const valid = name.trim() && /^https?:\/\/.+/i.test(url.trim()) && key.trim();
  const submit = async () => {
    if (!valid || busy) {
      return;
    }

    setBusy(true);
    const ok = await addCustomProvider(name, url, key);
    setBusy(false);
    if (ok) {
      (setName(''), setUrl(''), setKey(''), setOpen(false));
    }
  };

  return (
    <div>
      <button
        class="flex w-full items-center gap-1.5 rounded-md px-3 py-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Plus size={13} />
        {copy.settings.providers.add}
      </button>
      {open && (
        <div class="enter-soft mt-1 grid gap-2 rounded-lg border bg-card p-3">
          <p class="text-xs text-muted-foreground">{copy.settings.providers.customNote}</p>
          <Input
            placeholder={copy.settings.providers.nameExample}
            aria-label={copy.settings.providers.name}
            value={name}
            onInput={(e) => setName((e.target as HTMLInputElement).value)}
          />
          <Input
            placeholder="https://api.example.com/v1"
            aria-label={copy.settings.providers.baseUrl}
            value={url}
            spellcheck={false}
            onInput={(e) => setUrl((e.target as HTMLInputElement).value)}
          />
          <Input
            type="password"
            autocomplete="off"
            spellcheck={false}
            placeholder={copy.settings.providers.method.key}
            aria-label={copy.settings.providers.method.key}
            value={key}
            onInput={(e) => setKey((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => (e.key === 'Enter' ? submit() : escapeOnly(() => setOpen(false))(e))}
          />
          <Button variant="outline" class="h-9 justify-self-end" disabled={!valid || busy} onClick={submit}>
            {busy ? copy.common.checking : copy.common.add}
          </Button>
        </div>
      )}
    </div>
  );
}

function SectionHeading({ children }: { children: string }) {
  return <h4 class="px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{children}</h4>;
}

export function Providers() {
  const s = settings.value!;
  useEffect(() => {
    void refreshProviderUsage();
  }, []);

  const isConnected = (p: ProviderMeta) => {
    if (isUrlOnly(p)) {
      return s.models.some((m) => m.provider === p.id);
    }

    return !!s.authStatus[p.id]?.connected || !!s.keys[p.id];
  };

  const connected = s.providers.filter(isConnected);
  const available = s.providers.filter((p) => !isConnected(p));
  const renderCard = (p: ProviderMeta) => (isUrlOnly(p) ? <UrlProviderCard key={p.id} provider={p} /> : <ProviderCard key={p.id} provider={p} />);

  return (
    <div class="grid min-w-0 gap-4">
      {!s.encryptionAvailable && (
        <Alert>
          <span class="flex items-center gap-1.5">
            <KeyRound size={13} class="shrink-0" />
            {copy.settings.providers.noStorage}
          </span>
        </Alert>
      )}
      {connected.length > 0 && (
        <section class="grid min-w-0 grid-cols-1 gap-2">
          <SectionHeading>{copy.settings.providers.connected}</SectionHeading>
          {connected.map(renderCard)}
        </section>
      )}
      {available.length > 0 && (
        <section class="grid min-w-0 grid-cols-1 gap-2">
          <SectionHeading>{copy.settings.providers.available}</SectionHeading>
          {available.map(renderCard)}
        </section>
      )}
      <section class="grid min-w-0 grid-cols-1 gap-2">
        <SectionHeading>{copy.settings.providers.custom}</SectionHeading>
        {s.customProviders.map((c) => (
          <CustomCard key={c.id} id={c.id} />
        ))}
        <AddCustomProvider />
      </section>
      {s.encryptionAvailable && (
        <p class="flex items-center gap-1.5 px-1 text-[11px] text-muted-foreground">
          <ShieldCheck size={12} class="shrink-0 text-success" />
          {copy.settings.providers.keychain}
        </p>
      )}
    </div>
  );
}
