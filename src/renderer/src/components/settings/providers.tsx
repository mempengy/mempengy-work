import { KeyRound, Plug, Plus, ShieldCheck } from 'lucide-preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { ProviderMeta } from '../../../../shared/ipc'
import { addCustomProvider, clearKey, connectOllama, providerUsage, refreshProviderUsage, removeCustomProvider, saveKey, settings, usageLoading } from '@/state'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { UsageWindowRows } from '../UsageWindows'
import { Card, ConfirmRemove, escapeOnly } from './shared'

export function ProviderCard({ provider: p }: { provider: ProviderMeta }) {
  const s = settings.value!
  const has = !!s.keys[p.id]
  const n = s.models.filter((m) => m.provider === p.id).length
  const [open, setOpen] = useState(false)
  const [val, setVal] = useState('')
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => void (open && input.current?.focus()), [open])
  const submit = async () => {
    if (!val.trim() || busy) return
    setBusy(true)
    const ok = await saveKey(p.id, val)
    setBusy(false)
    if (ok) (setVal(''), setOpen(false))
  }
  const usage = providerUsage.value[p.id]
  const loading = !!usageLoading.value[p.id] || !!usageLoading.value['__all__']
  const showUsage = has && p.supportsUsageLimits
  const hint = p.auth.kind === 'apiKey' ? p.auth.hint : ''
  return (
    <Card
      avatar={p.mark}
      title={p.label}
      on={has}
      status={has ? `Connected · ${n} model${n === 1 ? '' : 's'}` : 'Not connected'}
      actions={
        <>
          <Button size="sm" variant={has ? 'ghost' : 'outline'} onClick={() => setOpen(!open)} aria-expanded={open}>
            {has ? 'Replace key' : 'Connect'}
          </Button>
          {has && <ConfirmRemove label={`Disconnect ${p.label}`} onConfirm={() => void clearKey(p.id)} />}
        </>
      }
    >
      {(open || showUsage) && (
        <div class="grid gap-3">
          {open && (
            <div class="enter-soft flex gap-2">
              <Input
                ref={input}
                type="password"
                autocomplete="off"
                spellcheck={false}
                placeholder={hint ? `API key (${hint})` : 'API key'}
                aria-label={`${p.label} API key`}
                value={val}
                onInput={(e) => setVal((e.target as HTMLInputElement).value)}
                onKeyDown={(e) => (e.key === 'Enter' ? submit() : escapeOnly(() => setOpen(false))(e))}
              />
              <Button class="h-9" disabled={!val.trim() || busy} onClick={submit}>
                {busy ? 'Checking…' : 'Save'}
              </Button>
            </div>
          )}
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
  const defaultUrl = p.auth.kind === 'url' ? p.auth.defaultUrl : ''
  const urlLabel = p.auth.kind === 'url' ? p.auth.label ?? `${p.label} address` : `${p.label} address`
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
      status={n ? `Connected · ${n} model${n === 1 ? '' : 's'}` : 'Not connected'}
      actions={
        <Button size="sm" variant={n ? 'ghost' : 'outline'} onClick={() => setOpen(!open)} aria-expanded={open}>
          {n ? 'Refresh' : 'Connect'}
        </Button>
      }
    >
      {open && (
        <div class="enter-soft flex gap-2">
          <Input aria-label={urlLabel} value={url} spellcheck={false} onInput={(e) => setUrl((e.target as HTMLInputElement).value)} onKeyDown={(e) => (e.key === 'Enter' ? go() : escapeOnly(() => setOpen(false))(e))} />
          <Button class="h-9" disabled={!url.trim() || busy} onClick={go}>
            {busy ? 'Checking…' : 'Connect'}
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
      status={n ? `Connected · ${n} model${n === 1 ? '' : 's'}` : s.keys[id] ? 'No models loaded yet' : 'Not connected'}
      actions={<ConfirmRemove label={`Remove ${c.name}`} onConfirm={() => void removeCustomProvider(id)} />}
    >
      <p class="px-3.5 font-mono text-[11px] text-muted-foreground">{c.baseUrl}</p>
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
    if (ok) ((setName(''), setUrl(''), setKey(''), setOpen(false)))
  }
  return (
    <div>
      <button class="flex w-full items-center gap-1.5 rounded-md px-3 py-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Plus size={13} /> Add provider…
      </button>
      {open && (
        <div class="enter-soft mt-1 grid gap-2 rounded-lg border bg-card p-3">
          <p class="text-xs text-muted-foreground">Any service that speaks the OpenAI API: point Mempengy at its base URL (ending in /v1) and give it a key. Its model list is loaded from the service.</p>
          <Input placeholder="Name, e.g. Work gateway" aria-label="Provider name" value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
          <Input placeholder="https://api.example.com/v1" aria-label="Base URL" value={url} spellcheck={false} onInput={(e) => setUrl((e.target as HTMLInputElement).value)} />
          <Input type="password" autocomplete="off" spellcheck={false} placeholder="API key" aria-label="API key" value={key} onInput={(e) => setKey((e.target as HTMLInputElement).value)} onKeyDown={(e) => (e.key === 'Enter' ? submit() : escapeOnly(() => setOpen(false))(e))} />
          <Button class="h-9 justify-self-end" disabled={!valid || busy} onClick={submit}>
            {busy ? 'Checking…' : 'Add'}
          </Button>
        </div>
      )}
    </div>
  )
}

export function Providers() {
  const s = settings.value!
  useEffect(() => {
    void refreshProviderUsage()
  }, [])
  return (
    <div class="grid gap-2">
      <div class={cn('mb-1 flex items-center gap-2 rounded-md px-3 py-2 text-xs', s.encryptionAvailable ? 'bg-muted text-muted-foreground' : 'bg-danger/10 text-danger')}>
        {s.encryptionAvailable ? <ShieldCheck size={14} class="shrink-0 text-success" /> : <KeyRound size={14} class="shrink-0" />}
        {s.encryptionAvailable ? 'Keys are locked in your Mac’s Keychain. Mempengy can’t show them again.' : 'Secure storage is unavailable, so keys cannot be saved.'}
      </div>
      {s.providers.map((p) => (p.auth.kind === 'apiKey' ? <ProviderCard key={p.id} provider={p} /> : <UrlProviderCard key={p.id} provider={p} />))}
      <div class="mt-3">
        <h4 class="mb-1.5 px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Custom providers</h4>
        {s.customProviders.map((c) => (
          <CustomCard key={c.id} id={c.id} />
        ))}
        <AddCustomProvider />
      </div>
    </div>
  )
}
