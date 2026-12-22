import { Check, Copy, ExternalLink, Globe, KeyRound, Loader2, Plug, Plus, ShieldCheck } from 'lucide-preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { ProviderAuthMethod, ProviderAuthState, ProviderMeta } from '../../../../shared/ipc'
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
} from '@/state'
import { Alert } from '../ui/alert'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Separator } from '../ui/separator'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs'
import { UsageWindowRows } from '../UsageWindows'
import { Card, ConfirmRemove, escapeOnly } from './shared'
import { theme } from '../../../../themes/active'

const isUrlOnly = (p: ProviderMeta) => p.auth.length === 1 && p.auth[0].kind === 'url'

const isBrowserAuth = (kind: ProviderAuthMethod['kind']) => kind === 'deviceCode' || kind === 'pkce'

const methodTabLabel = (kind: ProviderAuthMethod['kind']) =>
  isBrowserAuth(kind) ? 'Browser sign-in' : kind === 'apiKey' ? 'API key' : 'Server URL'

const methodTabIcon = (kind: ProviderAuthMethod['kind']) =>
  isBrowserAuth(kind) ? <Globe size={13} class="shrink-0" /> : kind === 'apiKey' ? <KeyRound size={13} class="shrink-0" /> : null

export function DeviceCodePanel({
  providerId,
  providerLabel,
  state,
  onStart,
  starting
}: {
  providerId: string
  providerLabel?: string
  state: ProviderAuthState | undefined
  onStart: () => void
  starting: boolean
}) {
  const [copied, setCopied] = useState(false)

  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      /* clipboard unavailable */
    }
  }

  if (state?.status === 'pending') {
    const hasCode = !!state.userCode
    return (
      <div class="enter-soft grid gap-3 rounded-lg border bg-muted/30 p-3">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 text-xs font-medium text-foreground">
            <Loader2 size={13} class="animate-spin text-primary" />
            <span>Waiting for approval in your browser…</span>
          </div>
          <Button type="button" size="sm" variant="ghost" class="h-7 px-2 text-xs text-muted-foreground hover:text-foreground" onClick={() => void cancelDeviceAuth(providerId)}>
            Cancel
          </Button>
        </div>
        {hasCode ? (
          <>
            <div class="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-background px-3 py-2.5 shadow-xs">
              <div class="grid gap-0.5">
                <span class="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Verification code</span>
                <code class="font-mono text-base font-semibold leading-none tracking-[0.18em]">{state.userCode}</code>
              </div>
              <div class="flex items-center gap-1.5">
                <Button type="button" size="sm" variant="outline" class="h-8 px-2.5 text-xs" onClick={() => void copyCode(state.userCode!)}>
                  {copied ? <Check size={12} class="text-success" /> : <Copy size={12} />}
                  {copied ? 'Copied' : 'Copy'}
                </Button>
                <Button type="button" size="sm" class="h-8 px-2.5 text-xs" onClick={() => void openProviderAuthUrl(providerId)}>
                  <ExternalLink size={12} />
                  Open browser
                </Button>
              </div>
            </div>
            <p class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <span class="truncate">
                Or visit <span class="font-mono text-foreground/80">{state.verificationUri}</span> and enter the code above.
              </span>
            </p>
          </>
        ) : (
          <div class="flex items-center justify-between gap-2 rounded-md border bg-background px-3 py-2.5 shadow-xs">
            <span class="text-xs text-muted-foreground">Complete sign-in in the opened browser tab.</span>
            <Button type="button" size="sm" variant="outline" class="h-8 shrink-0 px-2.5 text-xs" onClick={() => void openProviderAuthUrl(providerId)}>
              <ExternalLink size={12} />
              Open browser
            </Button>
          </div>
        )}
      </div>
    )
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
            <div class="truncate text-xs font-medium text-foreground">
              Sign in{providerLabel ? ` to ${providerLabel}` : ''}
            </div>
            <div class="truncate text-[11px] text-muted-foreground">
              Approve access in your browser to connect.
            </div>
          </div>
        </div>
        <Button type="button" size="sm" class="h-8 shrink-0 px-3 text-xs" disabled={starting} onClick={onStart}>
          {starting ? (
            <>
              <Loader2 size={12} class="animate-spin" />
              Starting…
            </>
          ) : (
            <>
              Continue
              <ExternalLink size={12} />
            </>
          )}
        </Button>
      </div>
    </div>
  )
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
  provider: ProviderMeta
  onConnected?: () => void
  onCancel?: () => void
  autoFocusKey?: boolean
}) {
  const authState = providerAuthStates.value[p.id]
  const [selectedKind, setSelectedKind] = useState<ProviderAuthMethod['kind']>(p.auth[0].kind)
  const [val, setVal] = useState('')
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const pending = authState?.status === 'pending'

  useEffect(() => {
    setSelectedKind(p.auth[0].kind)
    setVal('')
  }, [p.id])

  useEffect(() => {
    if (pending) {
      const browserMethod = p.auth.find((a) => isBrowserAuth(a.kind))
      if (browserMethod) setSelectedKind(browserMethod.kind)
    }
  }, [pending, p.auth])

  useEffect(() => {
    if (autoFocusKey && selectedKind === 'apiKey') input.current?.focus()
  }, [autoFocusKey, selectedKind])

  const submitKey = async () => {
    if (!val.trim() || busy) return
    setBusy(true)
    const ok = await saveKey(p.id, val)
    setBusy(false)
    if (ok) {
      setVal('')
      onConnected?.()
    }
  }

  const beginDeviceAuth = async () => {
    if (busy) return
    setBusy(true)
    await startDeviceAuth(p.id)
    setBusy(false)
  }

  const renderMethod = (method: ProviderAuthMethod) => {
    if (isBrowserAuth(method.kind)) {
      return <DeviceCodePanel providerId={p.id} providerLabel={p.label} state={authState} onStart={() => void beginDeviceAuth()} starting={busy} />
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
            placeholder={method.hint ? `API key (${method.hint})` : 'API key'}
            aria-label={`${p.label} API key`}
            value={val}
            onInput={(e) => setVal((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => (e.key === 'Enter' ? (e.preventDefault(), void submitKey()) : onCancel ? escapeOnly(onCancel)(e) : undefined)}
          />
          <Button type="button" size="sm" class="h-8 shrink-0 px-3 text-xs" disabled={!val.trim() || busy} onClick={() => void submitKey()}>
            {busy ? (
              <>
                <Loader2 size={12} class="animate-spin" />
                Checking…
              </>
            ) : (
              'Save'
            )}
          </Button>
        </div>
      )
    }
    return null
  }

  if (p.auth.length === 1) {
    return renderMethod(p.auth[0])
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
  )
}

export function ProviderCard({ provider: p }: { provider: ProviderMeta }) {
  const s = settings.value!
  const status = s.authStatus[p.id]
  const has = !!status?.connected || !!s.keys[p.id]
  const n = s.models.filter((m) => m.provider === p.id).length
  const [open, setOpen] = useState(false)
  const authState = providerAuthStates.value[p.id]
  const multiAuth = p.auth.length > 1

  useEffect(() => {
    if (authState?.status === 'pending') setOpen(true)
    if (authState?.status === 'authorized') setOpen(false)
  }, [authState?.status])

  const usage = providerUsage.value[p.id]
  const loading = !!usageLoading.value[p.id] || !!usageLoading.value['__all__']
  const showUsage = has && p.supportsUsageLimits

  const statusContent = !has ? (
    <span>Not connected</span>
  ) : status?.needsReauth ? (
    <span class="truncate text-warning">Sign-in expired · Reconnect required</span>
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
      <span class="shrink-0">
        {n} model{n === 1 ? '' : 's'}
      </span>
    </>
  )

  const actionLabel = open
    ? 'Close'
    : !has
      ? 'Connect'
      : status?.needsReauth
        ? 'Reconnect'
        : multiAuth
          ? 'Manage'
          : 'Replace key'

  return (
    <Card
      avatar={p.mark}
      title={p.label}
      on={has && !status?.needsReauth}
      status={
        <span class="flex min-w-0 items-center gap-1.5">
          {statusContent}
          {has && status?.method === 'oauth' && <Badge variant={status.needsReauth ? 'warning' : 'muted'}>OAuth</Badge>}
          {has && status?.method === 'apiKey' && <Badge variant="muted">API key</Badge>}
        </span>
      }
      actions={
        <>
          <Button
            size="sm"
            variant={has && !status?.needsReauth ? 'ghost' : 'outline'}
            onClick={() => setOpen(!open)}
            aria-expanded={open}
          >
            {actionLabel}
          </Button>
          {has && <ConfirmRemove label={`Disconnect ${p.label}`} onConfirm={() => void clearKey(p.id)} />}
        </>
      }
    >
      {(open || showUsage) && (
        <div class="grid gap-3">
          {open && (
            <ProviderAuthPicker
              provider={p}
              autoFocusKey
              onConnected={() => setOpen(false)}
              onCancel={() => setOpen(false)}
            />
          )}
          {open && showUsage && <Separator />}
          {showUsage && (
            <UsageWindowRows
              usage={usage}
              loading={loading}
              onRefresh={() => void refreshProviderUsage(p.id, true)}
            />
          )}
        </div>
      )}
    </Card>
  )
}

export function UrlProviderCard({ provider: p }: { provider: ProviderMeta }) {
  const s = settings.value!
  const n = s.models.filter((m) => m.provider === p.id).length
  const urlAuth = p.auth.find((a) => a.kind === 'url')
  const defaultUrl = urlAuth?.kind === 'url' ? urlAuth.defaultUrl : ''
  const urlLabel = urlAuth?.kind === 'url' ? urlAuth.label ?? `${p.label} address` : `${p.label} address`
  const [open, setOpen] = useState(false)
  const [url, setUrl] = useState(p.id === 'ollama' ? s.ollamaUrl : defaultUrl)
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true)
    const ok = await connectOllama(url)
    setBusy(false)
    if (ok) setOpen(false)
  }
  return (
    <Card
      avatar={p.mark}
      title={p.label}
      on={n > 0}
      status={
        <span class="flex items-center gap-1.5">
          <span>{n ? `${n} model${n === 1 ? '' : 's'}` : 'Not connected'}</span>
          {n > 0 && <Badge variant="muted">Local</Badge>}
        </span>
      }
      actions={
        <Button size="sm" variant={n ? 'ghost' : 'outline'} onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? 'Close' : n ? 'Manage' : 'Connect'}
        </Button>
      }
    >
      {open && (
        <div class="enter-soft flex gap-2">
          <Input aria-label={urlLabel} value={url} spellcheck={false} onInput={(e) => setUrl((e.target as HTMLInputElement).value)} onKeyDown={(e) => (e.key === 'Enter' ? go() : escapeOnly(() => setOpen(false))(e))} />
          <Button variant="outline" class="h-9 shrink-0" disabled={!url.trim() || busy} onClick={go}>
            {busy ? 'Checking…' : n ? 'Refresh' : 'Connect'}
          </Button>
        </div>
      )}
    </Card>
  )
}

export function CustomCard({ id }: { id: string }) {
  const s = settings.value!
  const c = s.customProviders.find((x) => x.id === id)!
  const n = s.models.filter((m) => m.provider === id).length
  return (
    <Card
      avatar={<Plug size={18} />}
      title={c.name}
      on={!!s.keys[id] && n > 0}
      status={
        <span class="flex items-center gap-1.5">
          <span>{n ? `${n} model${n === 1 ? '' : 's'}` : s.keys[id] ? 'No models loaded yet' : 'Not connected'}</span>
          {s.keys[id] && <Badge variant="muted">API key</Badge>}
        </span>
      }
      actions={<ConfirmRemove label={`Remove ${c.name}`} onConfirm={() => void removeCustomProvider(id)} />}
    >
      <p class="font-mono text-[11px] text-muted-foreground">{c.baseUrl}</p>
    </Card>
  )
}

export function AddCustomProvider() {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const valid = name.trim() && /^https?:\/\/.+/i.test(url.trim()) && key.trim()
  const submit = async () => {
    if (!valid || busy) return
    setBusy(true)
    const ok = await addCustomProvider(name, url, key)
    setBusy(false)
    if (ok) (setName(''), setUrl(''), setKey(''), setOpen(false))
  }
  return (
    <div>
      <button class="flex w-full items-center gap-1.5 rounded-md px-3 py-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Plus size={13} /> Add provider…
      </button>
      {open && (
        <div class="enter-soft mt-1 grid gap-2 rounded-lg border bg-card p-3">
          <p class="text-xs text-muted-foreground">Any service that speaks the OpenAI API: point {theme.brand.shortName} at its base URL (ending in /v1) and give it a key. Its model list is loaded from the service.</p>
          <Input placeholder="Name, e.g. Work gateway" aria-label="Provider name" value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
          <Input placeholder="https://api.example.com/v1" aria-label="Base URL" value={url} spellcheck={false} onInput={(e) => setUrl((e.target as HTMLInputElement).value)} />
          <Input type="password" autocomplete="off" spellcheck={false} placeholder="API key" aria-label="API key" value={key} onInput={(e) => setKey((e.target as HTMLInputElement).value)} onKeyDown={(e) => (e.key === 'Enter' ? submit() : escapeOnly(() => setOpen(false))(e))} />
          <Button variant="outline" class="h-9 justify-self-end" disabled={!valid || busy} onClick={submit}>
            {busy ? 'Checking…' : 'Add'}
          </Button>
        </div>
      )}
    </div>
  )
}

function SectionHeading({ children }: { children: string }) {
  return <h4 class="px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{children}</h4>
}

export function Providers() {
  const s = settings.value!
  useEffect(() => {
    void refreshProviderUsage()
  }, [])

  const isConnected = (p: ProviderMeta) => {
    if (isUrlOnly(p)) return s.models.some((m) => m.provider === p.id)
    return !!s.authStatus[p.id]?.connected || !!s.keys[p.id]
  }

  const connected = s.providers.filter(isConnected)
  const available = s.providers.filter((p) => !isConnected(p))
  const renderCard = (p: ProviderMeta) => (isUrlOnly(p) ? <UrlProviderCard key={p.id} provider={p} /> : <ProviderCard key={p.id} provider={p} />)

  return (
    <div class="grid min-w-0 gap-4">
      {!s.encryptionAvailable && (
        <Alert>
          <span class="flex items-center gap-1.5">
            <KeyRound size={13} class="shrink-0" />
            Secure storage is unavailable, so credentials cannot be saved.
          </span>
        </Alert>
      )}
      {connected.length > 0 && (
        <section class="grid min-w-0 grid-cols-1 gap-2">
          <SectionHeading>Connected</SectionHeading>
          {connected.map(renderCard)}
        </section>
      )}
      {available.length > 0 && (
        <section class="grid min-w-0 grid-cols-1 gap-2">
          <SectionHeading>Available</SectionHeading>
          {available.map(renderCard)}
        </section>
      )}
      <section class="grid min-w-0 grid-cols-1 gap-2">
        <SectionHeading>Custom providers</SectionHeading>
        {s.customProviders.map((c) => (
          <CustomCard key={c.id} id={c.id} />
        ))}
        <AddCustomProvider />
      </section>
      {s.encryptionAvailable && (
        <p class="flex items-center gap-1.5 px-1 text-[11px] text-muted-foreground">
          <ShieldCheck size={12} class="shrink-0 text-success" />
          Credentials are locked in your Mac’s Keychain. {theme.brand.shortName} can’t show them again.
        </p>
      )}
    </div>
  )
}
