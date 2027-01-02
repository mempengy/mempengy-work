import { places } from '../../state/library';
import { canLendKeyTo } from '../../state/key-sharing';
import { KeyRound, Plug, Plus, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ProviderMeta } from '@mempengy/shared/ipc';
import type { settings } from '@/state';
import { useSettingsScope } from '../../state/settings-scope';
import { useProviders } from '../../state/providers';
import { Alert } from '../ui/alert';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Separator } from '../ui/separator';
import { UsageWindowRows } from '../usage-windows';
import { Card, ConfirmRemove, escapeOnly } from './shared';
import { ProviderAuthPicker } from './provider-auth';
import { copy } from '@mempengy/themes/active';

const isUrlOnly = (provider: ProviderMeta) => provider.auth.length === 1 && provider.auth[0].kind === 'url';

function providerStatusLine(isConnected: boolean, status: { needsReauth?: boolean; account?: string } | undefined, modelCount: number) {
  if (!isConnected) {
    return <span>{copy.settings.providers.notConnected}</span>;
  }

  if (status?.needsReauth) {
    return <span className="truncate text-warning">{copy.settings.providers.expired}</span>;
  }

  return (
    <>
      {status?.account && (
        <>
          <span className="min-w-0 truncate" title={status.account}>
            {status.account}
          </span>
          <span className="shrink-0">·</span>
        </>
      )}
      <span className="shrink-0">{copy.settings.providers.models(modelCount)}</span>
    </>
  );
}

function providerActionLabel(state: { isOpen: boolean; isConnected: boolean; needsReauth: boolean }): string {
  if (state.isOpen) {
    return copy.common.close;
  }

  if (!state.isConnected) {
    return copy.common.connect;
  }

  if (state.needsReauth) {
    return copy.settings.providers.reconnect;
  }

  return copy.settings.providers.manage;
}

/** A card opens while its sign-in is under way and closes once it succeeds. */
function useOpenDuringSignIn(providerId: string) {
  const { providerAuthStates } = useProviders();
  const [open, setOpen] = useState(false);
  const authState = providerAuthStates.value[providerId];

  useEffect(() => {
    if (authState?.status === 'pending') {
      setOpen(true);
    }

    if (authState?.status === 'authorized') {
      setOpen(false);
    }
  }, [authState?.status]);

  return [open, setOpen] as const;
}

type AuthStatus = NonNullable<typeof settings.value>['authStatus'][string] | undefined;

function ProviderStatus({ isConnected, status, modelCount }: { isConnected: boolean; status: AuthStatus; modelCount: number }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {providerStatusLine(isConnected, status, modelCount)}
      {isConnected && status?.method === 'oauth' && <Badge variant={status.needsReauth ? 'warning' : 'muted'}>{copy.settings.providers.oauth}</Badge>}
      {isConnected && status?.method === 'apiKey' && <Badge variant="muted">{copy.settings.providers.method.key}</Badge>}
    </span>
  );
}

/** The sign-in form and the usage limits under a card. */
function ProviderDetails({ provider, isOpen, hasUsage, onClose }: { provider: ProviderMeta; isOpen: boolean; hasUsage: boolean; onClose: () => void }) {
  const { usageLoading, providerUsage, refreshProviderUsage } = useProviders();
  const loading = !!usageLoading.value[provider.id] || !!usageLoading.value['__all__'];

  return (
    <div className="grid gap-3">
      {isOpen && <ProviderAuthPicker provider={provider} autoFocusKey onConnected={onClose} onCancel={onClose} />}
      {isOpen && hasUsage && <Separator />}
      {hasUsage && (
        <UsageWindowRows
          usage={providerUsage.value[provider.id]}
          loading={loading}
          onRefresh={() => void refreshProviderUsage(provider.id, true)}
          manageUrl={provider.usageUrl}
        />
      )}
    </div>
  );
}

export function ProviderCard({ provider }: { provider: ProviderMeta }) {
  const { settings } = useSettingsScope();
  const { clearKey } = useProviders();
  const current = settings.value!;
  const status = current.authStatus[provider.id];
  const has = !!status?.connected || !!current.keys[provider.id];
  const count = current.models.filter((model) => model.provider === provider.id).length;
  const [open, setOpen] = useOpenDuringSignIn(provider.id);
  const needsReauth = !!status?.needsReauth;
  const showUsage = has && !!provider.supportsUsageLimits;
  const actionLabel = providerActionLabel({ isOpen: open, isConnected: has, needsReauth });

  return (
    <Card
      avatar={provider.mark}
      title={provider.label}
      on={has && !needsReauth}
      status={<ProviderStatus isConnected={has} status={status} modelCount={count} />}
      actions={
        <>
          <Button size="sm" variant={has && !needsReauth ? 'ghost' : 'outline'} onClick={() => setOpen(!open)} aria-expanded={open}>
            {actionLabel}
          </Button>
          {has && <ConfirmRemove label={copy.settings.providers.disconnect(provider.label)} onConfirm={() => void clearKey(provider.id)} />}
        </>
      }
    >
      {(open || showUsage) && <ProviderDetails provider={provider} isOpen={open} hasUsage={showUsage} onClose={() => setOpen(false)} />}
    </Card>
  );
}

/** What the address field is called and starts with. */
function urlField(provider: ProviderMeta, ollamaUrl: string) {
  const auth = provider.auth.find((method) => method.kind === 'url');
  const fallback = copy.settings.providers.address(provider.label);
  if (auth?.kind !== 'url') {
    return { label: fallback, start: '' };
  }

  return { label: auth.label ?? fallback, start: provider.id === 'ollama' ? ollamaUrl : auth.defaultUrl };
}

function UrlForm({ provider, hasModels, onClose }: { provider: ProviderMeta; hasModels: boolean; onClose: () => void }) {
  const { settings } = useSettingsScope();
  const { connectOllama } = useProviders();
  const field = urlField(provider, settings.value!.ollamaUrl);
  const [url, setUrl] = useState(field.start);
  const [busy, setBusy] = useState(false);
  const connect = async () => {
    setBusy(true);
    const ok = await connectOllama(url);
    setBusy(false);
    if (ok) {
      onClose();
    }
  };

  const checkLabel = hasModels ? copy.common.refresh : copy.common.connect;

  return (
    <div className="enter-soft flex gap-2">
      <Input
        aria-label={field.label}
        value={url}
        spellCheck={false}
        onChange={(e) => setUrl((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => (e.key === 'Enter' ? connect() : escapeOnly(onClose)(e))}
      />
      <Button variant="outline" className="h-9 shrink-0" disabled={!url.trim() || busy} onClick={connect}>
        {busy ? copy.common.checking : checkLabel}
      </Button>
    </div>
  );
}

export function UrlProviderCard({ provider }: { provider: ProviderMeta }) {
  const { settings } = useSettingsScope();
  const count = settings.value!.models.filter((model) => model.provider === provider.id).length;
  const [open, setOpen] = useState(false);
  const closedLabel = count ? copy.settings.providers.manage : copy.common.connect;

  return (
    <Card
      avatar={provider.mark}
      title={provider.label}
      on={count > 0}
      status={
        <span className="flex items-center gap-1.5">
          <span>{count ? copy.settings.providers.models(count) : copy.settings.providers.notConnected}</span>
          {count > 0 && <Badge variant="muted">{copy.settings.providers.local}</Badge>}
        </span>
      }
      actions={
        <Button size="sm" variant={count ? 'ghost' : 'outline'} onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? copy.common.close : closedLabel}
        </Button>
      }
    >
      {open && <UrlForm provider={provider} hasModels={count > 0} onClose={() => setOpen(false)} />}
    </Card>
  );
}

export function CustomCard({ id }: { id: string }) {
  const { settings } = useSettingsScope();
  const { removeCustomProvider } = useProviders();
  const current = settings.value!;
  const custom = current.customProviders.find((candidate) => candidate.id === id)!;
  const count = current.models.filter((model) => model.provider === id).length;

  const emptyStatus = current.keys[id] ? copy.settings.providers.noModels : copy.settings.providers.notConnected;

  return (
    <Card
      avatar={<Plug size={18} />}
      title={custom.name}
      on={!!current.keys[id] && count > 0}
      status={
        <span className="flex items-center gap-1.5">
          <span>{count ? copy.settings.providers.models(count) : emptyStatus}</span>
          {current.keys[id] && <Badge variant="muted">{copy.settings.providers.method.key}</Badge>}
        </span>
      }
      actions={<ConfirmRemove label={copy.settings.providers.remove(custom.name)} onConfirm={() => void removeCustomProvider(id)} />}
    >
      <p className="font-mono text-[11px] text-muted-foreground">{custom.baseUrl}</p>
    </Card>
  );
}

export function AddCustomProvider() {
  const { addCustomProvider } = useProviders();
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
        className="flex w-full items-center gap-1.5 rounded-md px-3 py-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Plus size={13} />
        {copy.settings.providers.add}
      </button>
      {open && (
        <div className="enter-soft mt-1 grid gap-2 rounded-lg border bg-card p-3">
          <p className="text-xs text-muted-foreground">{copy.settings.providers.customNote}</p>
          <Input
            placeholder={copy.settings.providers.nameExample}
            aria-label={copy.settings.providers.name}
            value={name}
            onChange={(e) => setName((e.target as HTMLInputElement).value)}
          />
          <Input
            placeholder="https://api.example.com/v1"
            aria-label={copy.settings.providers.baseUrl}
            value={url}
            spellCheck={false}
            onChange={(e) => setUrl((e.target as HTMLInputElement).value)}
          />
          <Input
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={copy.settings.providers.method.key}
            aria-label={copy.settings.providers.method.key}
            value={key}
            onChange={(e) => setKey((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => (e.key === 'Enter' ? submit() : escapeOnly(() => setOpen(false))(e))}
          />
          <Button variant="outline" className="h-9 justify-self-end" disabled={!valid || busy} onClick={submit}>
            {busy ? copy.common.checking : copy.common.add}
          </Button>
        </div>
      )}
    </div>
  );
}

function SectionHeading({ children }: { children: string }) {
  return <h4 className="px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{children}</h4>;
}

export function Providers() {
  const { settings, placeId } = useSettingsScope();
  const { refreshProviderUsage } = useProviders();
  const current = settings.value!;
  useEffect(() => {
    void refreshProviderUsage();
  }, [refreshProviderUsage]);

  const isConnected = (provider: ProviderMeta) => {
    if (isUrlOnly(provider)) {
      return current.models.some((model) => model.provider === provider.id);
    }

    return !!current.authStatus[provider.id]?.connected || !!current.keys[provider.id];
  };

  const host = places.value.find((place) => place.id === placeId);
  const managed = current.providers.filter((provider) => provider.source);
  const regular = current.providers.filter((provider) => !provider.source && (!host || isConnected(provider)));
  const connected = regular.filter(isConnected);
  const available = regular.filter((provider) => !isConnected(provider));
  const renderCard = (provider: ProviderMeta) =>
    isUrlOnly(provider) ? <UrlProviderCard key={provider.id} provider={provider} /> : <ProviderCard key={provider.id} provider={provider} />;

  return (
    <div className="grid min-w-0 gap-4">
      {managed.length > 0 && (
        <section className="grid min-w-0 grid-cols-1 gap-2">
          <SectionHeading>{copy.model.providedBy(host?.name ?? copy.model.server)}</SectionHeading>
          {managed.map((provider) => {
            const modelCount = current.models.filter((model) => model.provider === provider.id).length;

            return (
              <Card
                key={provider.id}
                avatar={provider.label.slice(0, 1).toUpperCase()}
                title={provider.label}
                on
                status={<span>{copy.settings.providers.models(modelCount)}</span>}
                actions={<Badge variant="muted">{copy.model.managed}</Badge>}
              />
            );
          })}
        </section>
      )}
      {canLendKeyTo(places.value, placeId) && (
        <div className="rounded-lg border bg-sidebar px-3.5 py-2.5 text-xs text-muted-foreground">{copy.model.useDesktopKeyHint}</div>
      )}
      {!current.encryptionAvailable && (
        <Alert>
          <span className="flex items-center gap-1.5">
            <KeyRound size={13} className="shrink-0" />
            {copy.settings.providers.noStorage}
          </span>
        </Alert>
      )}
      {connected.length > 0 && (
        <section className="grid min-w-0 grid-cols-1 gap-2">
          <SectionHeading>{copy.settings.providers.connected}</SectionHeading>
          {connected.map(renderCard)}
        </section>
      )}
      {available.length > 0 && (
        <section className="grid min-w-0 grid-cols-1 gap-2">
          <SectionHeading>{copy.settings.providers.available}</SectionHeading>
          {available.map(renderCard)}
        </section>
      )}
      {!host && (
        <section className="grid min-w-0 grid-cols-1 gap-2">
          <SectionHeading>{copy.settings.providers.custom}</SectionHeading>
          {current.customProviders.map((custom) => (
            <CustomCard key={custom.id} id={custom.id} />
          ))}
          <AddCustomProvider />
        </section>
      )}
      {current.encryptionAvailable && (
        <p className="flex items-center gap-1.5 px-1 text-[11px] text-muted-foreground">
          <ShieldCheck size={12} className="shrink-0 text-success" />
          {copy.settings.providers.keychain}
        </p>
      )}
    </div>
  );
}
