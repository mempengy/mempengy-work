import * as D from '@radix-ui/react-dialog'
import * as T from '@radix-ui/react-tabs'
import { AlertCircle, Check, ChevronDown, Cpu, ExternalLink, FolderInput, FolderOpen, GitFork, KeyRound, LogOut, Plug, Plus, RefreshCw, Brain, Puzzle, RotateCw, ScrollText, Search, ShieldCheck, SlidersHorizontal, Sparkles, Store, Trash2, X } from 'lucide-preact'
import { Fragment, type ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { PROVIDERS, SEARCH_PROVIDERS, type CatalogPlugin, type GithubSkillPreview, type InstalledPlugin, type McpServerInfo, type MemoryNote, type PluginPreview, type PluginsState, type ProjectInstructions, type ProviderId, type SearchProviderId, type SkillInfo } from '../../../shared/ipc'
import { ago, addCustomProvider, baseName, clearKey, connectOllama, invoke, modelKey, notice, pluginSection, removeCustomProvider, saveKey, settings, settingsOpen, settingsTab, updateSettings } from '@/state'
import { overlays } from '@/layout'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'
import { ModelSelect } from './ModelSelect'
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs'

const field = 'h-9 w-full rounded-md border bg-card px-3 text-[13px] outline-none transition-shadow placeholder:text-muted-foreground/70 focus:ring-2 focus:ring-ring disabled:opacity-50'

const TABS = [
  { id: 'providers', group: 'Models', label: 'Providers', icon: KeyRound, blurb: 'Connect the services that supply models. Keys never leave this Mac.' },
  { id: 'models', group: 'Models', label: 'Models', icon: Cpu, blurb: 'Choose which model Pengy uses by default.' },
  { id: 'instructions', group: 'Personalize', label: 'Instructions', icon: ScrollText, blurb: 'Tell Pengy how you like to work. It follows this in every task.' },
  { id: 'memory', group: 'Personalize', label: 'Memory', icon: Brain, blurb: 'What Pengy has learned about you across tasks. You decide what stays.' },
  { id: 'advanced', group: 'System', label: 'Advanced', icon: SlidersHorizontal, blurb: 'Fine-tune how long conversations are handled.' }
] as const

/** Radix closes the whole dialog on Esc; inside an inline editor Esc should only close the editor. */
const escapeOnly = (fn: () => void) => (e: KeyboardEvent) => {
  if (e.key === 'Escape') {
    e.stopPropagation()
    fn()
  }
}

const MARK: Record<string, string> = { anthropic: 'An', openai: 'AI', google: 'Gm', openrouter: 'OR', 'opencode-go': 'Go', opencode: 'Zn', ollama: 'Ol' }

const Dot = ({ on }: { on: boolean }) => <span class={cn('inline-block h-1.5 w-1.5 rounded-full', on ? 'bg-success' : 'bg-muted-foreground/40')} />

/** A card for one item in a list: avatar, title and status on the left, actions on the right, optional expanding body. */
function Card({ avatar, title, status, on, actions, children }: { avatar: ComponentChildren; title: string; status: ComponentChildren; on: boolean; actions?: ComponentChildren; children?: ComponentChildren }) {
  return (
    <div class="rounded-lg border bg-card">
      <div class="flex items-center gap-3 px-3.5 py-3">
        <div class={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[12px] font-semibold', on ? 'bg-success/15 text-success' : 'bg-muted text-muted-foreground')}>{avatar}</div>
        <div class="min-w-0 flex-1">
          <div class="truncate text-[13px] font-medium">{title}</div>
          <div class="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Dot on={on} />
            {status}
          </div>
        </div>
        <div class="flex shrink-0 items-center gap-1">{actions}</div>
      </div>
      {children && <div class="border-t px-3.5 py-3">{children}</div>}
    </div>
  )
}

/** Remove with a second click, so one slip never deletes a key or connector. */
function ConfirmRemove({ label, onConfirm, disabled }: { label: string; onConfirm: () => void; disabled?: boolean }) {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 3000)
    return () => clearTimeout(t)
  }, [armed])
  return armed ? (
    <Button size="sm" variant="danger" onClick={() => (setArmed(false), onConfirm())} onBlur={() => setArmed(false)} autofocus>
      Confirm
    </Button>
  ) : (
    <Button size="icon" variant="ghost" disabled={disabled} onClick={() => setArmed(true)} aria-label={label} title={label}>
      <Trash2 size={14} />
    </Button>
  )
}

function ProviderCard({ id }: { id: ProviderId }) {
  const p = PROVIDERS.find((x) => x.id === id)!
  const s = settings.value!
  const has = s.keys[id]
  const n = s.models.filter((m) => m.provider === id).length
  const [open, setOpen] = useState(false)
  const [val, setVal] = useState('')
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => void (open && input.current?.focus()), [open])
  const submit = async () => {
    if (!val.trim() || busy) return
    setBusy(true)
    const ok = await saveKey(id, val)
    setBusy(false)
    if (ok) (setVal(''), setOpen(false))
  }
  return (
    <Card
      avatar={MARK[id]}
      title={p.label}
      on={has}
      status={has ? `Connected · ${n} model${n === 1 ? '' : 's'}` : 'Not connected'}
      actions={
        <>
          <Button size="sm" variant={has ? 'ghost' : 'outline'} onClick={() => setOpen(!open)} aria-expanded={open}>
            {has ? 'Replace key' : 'Connect'}
          </Button>
          {has && <ConfirmRemove label={`Disconnect ${p.label}`} onConfirm={() => void clearKey(id)} />}
        </>
      }
    >
      {open && (
        <div class="enter-soft flex gap-2">
          <input
            ref={input}
            class={field}
            type="password"
            autocomplete="off"
            spellcheck={false}
            placeholder={`API key (${p.hint})`}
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
    </Card>
  )
}

function OllamaCard() {
  const s = settings.value!
  const n = s.models.filter((m) => m.provider === 'ollama').length
  const [open, setOpen] = useState(false)
  const [url, setUrl] = useState(s.ollamaUrl)
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true)
    const ok = await connectOllama(url)
    setBusy(false)
    if (ok) setOpen(false)
  }
  return (
    <Card
      avatar={MARK.ollama}
      title="Ollama (local)"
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
          <input class={field} aria-label="Ollama address" value={url} spellcheck={false} onInput={(e) => setUrl((e.target as HTMLInputElement).value)} onKeyDown={(e) => (e.key === 'Enter' ? go() : escapeOnly(() => setOpen(false))(e))} />
          <Button class="h-9" disabled={!url.trim() || busy} onClick={go}>
            {busy ? 'Checking…' : 'Connect'}
          </Button>
        </div>
      )}
    </Card>
  )
}

function CustomCard({ id }: { id: string }) {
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

function AddCustomProvider() {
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
          <p class="text-xs text-muted-foreground">Any service that speaks the OpenAI API: point Pengy at its base URL (ending in /v1) and give it a key. Its model list is loaded from the service.</p>
          <input class={field} placeholder="Name, e.g. Work gateway" aria-label="Provider name" value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
          <input class={field} placeholder="https://api.example.com/v1" aria-label="Base URL" value={url} spellcheck={false} onInput={(e) => setUrl((e.target as HTMLInputElement).value)} />
          <input class={field} type="password" autocomplete="off" spellcheck={false} placeholder="API key" aria-label="API key" value={key} onInput={(e) => setKey((e.target as HTMLInputElement).value)} onKeyDown={(e) => (e.key === 'Enter' ? submit() : escapeOnly(() => setOpen(false))(e))} />
          <Button class="h-9 justify-self-end" disabled={!valid || busy} onClick={submit}>
            {busy ? 'Checking…' : 'Add'}
          </Button>
        </div>
      )}
    </div>
  )
}

function Providers() {
  const s = settings.value!
  return (
    <div class="grid gap-2">
      <div class={cn('mb-1 flex items-center gap-2 rounded-md px-3 py-2 text-xs', s.encryptionAvailable ? 'bg-muted text-muted-foreground' : 'bg-danger/10 text-danger')}>
        {s.encryptionAvailable ? <ShieldCheck size={14} class="shrink-0 text-success" /> : <KeyRound size={14} class="shrink-0" />}
        {s.encryptionAvailable ? 'Keys are encrypted with the macOS Keychain and are never shown again.' : 'Secure storage is unavailable, so keys cannot be saved.'}
      </div>
      {PROVIDERS.filter((p) => p.needsKey).map((p) => (
        <ProviderCard key={p.id} id={p.id} />
      ))}
      <OllamaCard />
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

function Models() {
  const s = settings.value!
  // The list comes from the providers: Pengy refreshes it on every load, and the user never adds or removes a model.
  const groups = [...PROVIDERS.filter((p) => s.keys[p.id] || p.id === 'ollama').map((p) => ({ id: p.id as string, label: p.label })), ...s.customProviders.map((c) => ({ id: c.id, label: c.name }))]
  if (!s.models.length)
    return (
      <div class="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-12 text-center">
        <Cpu size={22} class="text-muted-foreground" />
        <div>
          <div class="text-[13px] font-medium">No models yet</div>
          <div class="mt-0.5 text-xs text-muted-foreground">Connect a provider and its models appear here.</div>
        </div>
        <Button size="sm" variant="outline" onClick={() => (settingsTab.value = 'providers')}>
          Go to Providers
        </Button>
      </div>
    )
  return (
    <div class="grid gap-5">
      <section>
        <h4 class="mb-1.5 px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Default model</h4>
        <ModelSelect variant="field" />
        <p class="mt-1.5 px-1 text-xs text-muted-foreground">Used for every chat. The picker in the chat box can switch it any time.</p>
      </section>
      <section>
        <h4 class="mb-1.5 px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">All models</h4>
        <div class="grid gap-3">
          {groups.map((g) => {
            const ms = s.models.filter((m) => m.provider === g.id)
            if (!ms.length) return null
            return (
              <div key={g.id}>
                <h5 class="mb-1 px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{g.label}</h5>
                <div class="divide-y overflow-hidden rounded-lg border bg-card">
                  {ms.map((m) => {
                    const active = modelKey(m) === s.activeModel
                    return (
                      <div key={modelKey(m)} class="flex items-center gap-2 pr-2">
                        <div class="min-w-0 flex-1 truncate px-3.5 py-2.5 font-mono text-xs">{m.id}</div>
                        {active && <span class="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">Default</span>}
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}
          <p class="px-1 text-xs text-muted-foreground">Pengy asks each provider for its models on every launch, so this list always matches what your keys can use.</p>
        </div>
      </section>
    </div>
  )
}

const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

type AuthMode = 'none' | 'oauth' | 'bearer' | 'client_credentials' | 'headers'
const AUTH_MODES: { id: AuthMode; label: string; hint: string }[] = [
  { id: 'none', label: 'None', hint: 'The server is open, or you will add headers yourself.' },
  { id: 'oauth', label: 'OAuth', hint: 'Sign in with your account in the browser. Most hosted servers use this.' },
  { id: 'bearer', label: 'Token', hint: 'A personal access token or API key, sent as a bearer token.' },
  { id: 'client_credentials', label: 'Client ID & secret', hint: 'For service accounts: no browser, the app signs in as itself.' },
  { id: 'headers', label: 'Custom headers', hint: 'Any other header the server expects, such as X-API-Key.' }
]
const AUTH_LABEL: Record<string, string> = { none: '', header: 'Token or headers', oauth: 'OAuth', client_credentials: 'Client credentials' }

const Label = ({ text, hint, children }: { text: string; hint?: string; children: ComponentChildren }) => (
  <label class="grid gap-1 text-xs font-medium">
    <span>
      {text} {hint && <span class="font-normal text-muted-foreground">{hint}</span>}
    </span>
    {children}
  </label>
)

function Connectors() {
  const [list, setList] = useState<McpServerInfo[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [adding, setAdding] = useState(false)
  const [signing, setSigning] = useState<string | null>(null) // connector waiting for the browser
  const [name, setName] = useState('')
  const [target, setTarget] = useState('')
  const [mode, setMode] = useState<AuthMode>('none')
  const [rows, setRows] = useState([{ name: '', value: '' }])
  const [token, setToken] = useState('')
  const [cid, setCid] = useState('')
  const [secret, setSecret] = useState('')
  const [scope, setScope] = useState('')
  const [issuer, setIssuer] = useState('')
  const [openTools, setOpenTools] = useState<string | null>(null)
  const run = async (p: Promise<McpServerInfo[]>) => {
    setBusy(true)
    setErr('')
    try {
      setList(await p)
      return true
    } catch (e) {
      setErr(errText(e))
      return false
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => void run(invoke('mcp:list')), [])
  const isUrl = /^https?:\/\//.test(target.trim())
  const modes = isUrl ? AUTH_MODES : []
  const reset = () => (setName(''), setTarget(''), setMode('none'), setRows([{ name: '', value: '' }]), setToken(''), setCid(''), setSecret(''), setScope(''), setIssuer(''))
  const needsFields = isUrl && ((mode === 'bearer' && !token.trim()) || (mode === 'client_credentials' && (!cid.trim() || !secret.trim())))

  const signIn = async (n: string) => {
    setSigning(n)
    setErr('')
    try {
      setList(await invoke('mcp:signin', n))
    } catch (e) {
      const m = errText(e)
      if (!/cancelled/i.test(m)) setErr(m)
      setList(await invoke('mcp:list').catch(() => list))
    } finally {
      setSigning(null)
    }
  }
  const add = async () => {
    const secrets = (mode === 'headers' || !isUrl ? rows : []).filter((r) => r.name.trim())
    const auth = !isUrl ? undefined : mode === 'bearer' ? { type: 'bearer' as const, token } : mode === 'oauth' ? { type: 'oauth' as const, clientId: cid, clientSecret: secret, scope } : mode === 'client_credentials' ? { type: 'client_credentials' as const, clientId: cid, clientSecret: secret, scope, issuer } : undefined
    const n = name.trim()
    if (await run(invoke('mcp:add', n, { target, secrets, auth }))) {
      const wantsSignIn = mode === 'oauth' && isUrl
      reset()
      setAdding(false)
      if (wantsSignIn) void signIn(n) // the next step is always signing in, so start it
    }
  }
  const setRow = (i: number, patch: Partial<{ name: string; value: string }>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const pairRows = (placeholder: string) => (
    <div class="grid gap-1.5">
      {rows.map((r, i) => (
        <div key={i} class="flex gap-2">
          <input class={cn(field, 'w-44 font-mono text-xs')} placeholder={placeholder} spellcheck={false} aria-label="Name" value={r.name} onInput={(e) => setRow(i, { name: (e.target as HTMLInputElement).value })} />
          <input class={cn(field, 'font-mono text-xs')} type="password" autocomplete="off" placeholder="value" aria-label="Value" value={r.value} onInput={(e) => setRow(i, { value: (e.target as HTMLInputElement).value })} />
          <Button size="icon" variant="ghost" class="h-9 w-9" aria-label="Remove row" onClick={() => setRows(rows.length > 1 ? rows.filter((_, j) => j !== i) : [{ name: '', value: '' }])}>
            <X size={13} />
          </Button>
        </div>
      ))}
      <button class="flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground" onClick={() => setRows([...rows, { name: '', value: '' }])}>
        <Plus size={12} /> Add another
      </button>
    </div>
  )

  return (
    <div class="grid gap-2">
      {list === null && busy && <div class="py-6 text-center text-xs text-muted-foreground">Connecting to your servers…</div>}
      {list?.length === 0 && !adding && (
        <div class="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center">
          <Plug size={22} class="text-muted-foreground" />
          <div>
            <div class="text-[13px] font-medium">No connectors yet</div>
            <div class="mx-auto mt-0.5 max-w-xs text-xs text-muted-foreground">Connectors add tools such as search, databases or other apps. Their tools ask for approval before they run.</div>
          </div>
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <Plus size={13} /> Add a connector
          </Button>
        </div>
      )}
      {list?.map((m) => {
        const waiting = signing === m.name
        const label = AUTH_LABEL[m.auth]
        return (
          <Card
            key={m.name}
            avatar={m.name[0].toUpperCase()}
            title={m.name}
            on={!!m.ok}
            status={
              waiting ? (
                <span class="animate-pulse">Waiting for you to sign in in your browser…</span>
              ) : m.ok ? (
                `Connected · ${m.tools.length} tool${m.tools.length === 1 ? '' : 's'}${label ? ` · ${label}` : ''}`
              ) : m.needsSignIn ? (
                <span class="text-warning">Sign-in needed</span>
              ) : (
                <span class="text-danger">Could not connect</span>
              )
            }
            actions={
              <>
                {waiting ? (
                  <Button size="sm" variant="outline" onClick={() => void invoke('mcp:cancelsignin', m.name)}>
                    Cancel
                  </Button>
                ) : m.needsSignIn || (m.auth === 'oauth' && !m.ok) ? (
                  <Button size="sm" disabled={busy || signing !== null} onClick={() => void signIn(m.name)}>
                    <ExternalLink size={13} /> Sign in
                  </Button>
                ) : m.auth === 'oauth' && m.signedIn ? (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(invoke('mcp:signout', m.name))}>
                    <LogOut size={13} /> Sign out
                  </Button>
                ) : null}
                {m.plugin ? <span class="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground" title="Manage it in Plugins">Plugin: {m.plugin}</span> : <ConfirmRemove label={`Remove ${m.name}`} disabled={busy || waiting} onConfirm={() => void run(invoke('mcp:remove', m.name))} />}
              </>
            }
          >
            <div class="grid gap-1.5">
              <div class="truncate font-mono text-xs text-muted-foreground" title={m.target}>{m.target}</div>
              {m.secretNames.length > 0 && <div class="text-xs text-muted-foreground">Secrets set: {m.secretNames.join(', ')} (values hidden)</div>}
              {m.needsSignIn && !waiting && <div class="text-xs text-muted-foreground">This server needs you to sign in. A browser window opens; come back here when you are done.</div>}
              {m.error && (
                <div class="flex items-start gap-1.5 rounded-md bg-danger/10 px-2 py-1.5 text-xs text-danger">
                  <AlertCircle size={13} class="mt-px shrink-0" />
                  <span class="select-text break-words">{m.error}</span>
                </div>
              )}
              {m.tools.length > 0 && (
                <>
                  <button class="flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground" aria-expanded={openTools === m.name} onClick={() => setOpenTools(openTools === m.name ? null : m.name)}>
                    <ChevronDown size={12} class={cn('transition-transform', openTools !== m.name && '-rotate-90')} /> Tools
                  </button>
                  {openTools === m.name && (
                    <div class="enter-soft flex flex-wrap gap-1">
                      {m.tools.map((t) => (
                        <code class="rounded bg-muted px-1.5 py-0.5 text-[11px]">{t}</code>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          </Card>
        )
      })}
      {adding && (
        <div class="enter-soft grid gap-3 rounded-lg border bg-card p-3.5">
          <div class="grid grid-cols-[9rem_1fr] gap-2">
            <Label text="Name">
              <input class={field} placeholder="github" spellcheck={false} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
            </Label>
            <Label text="Command or URL">
              <input class={field} placeholder="npx -y @org/server   or   https://…/mcp" spellcheck={false} value={target} onInput={(e) => setTarget((e.target as HTMLInputElement).value)} />
            </Label>
          </div>

          {isUrl ? (
            <div class="enter-soft grid gap-2.5">
              <div class="grid gap-1.5">
                <div class="text-xs font-medium">Authentication</div>
                <div role="radiogroup" aria-label="Authentication" class="flex flex-wrap gap-1.5">
                  {modes.map((m) => (
                    <button key={m.id} role="radio" aria-checked={mode === m.id} class={cn('h-7 rounded-md border px-2.5 text-xs transition-colors', mode === m.id ? 'border-primary bg-primary/10 font-medium text-primary' : 'hover:bg-accent')} onClick={() => (setMode(m.id), setCid(''), setSecret(''), setScope(''), setIssuer(''), setToken(''))}>
                      {m.label}
                    </button>
                  ))}
                </div>
                <p class="text-xs text-muted-foreground">{modes.find((m) => m.id === mode)?.hint}</p>
              </div>
              {mode === 'bearer' && (
                <Label text="Token">
                  <input class={cn(field, 'font-mono text-xs')} type="password" autocomplete="off" placeholder="ghp_…" value={token} onInput={(e) => setToken((e.target as HTMLInputElement).value)} />
                </Label>
              )}
              {mode === 'headers' && pairRows('X-API-Key')}
              {mode === 'client_credentials' && (
                <div class="grid gap-2">
                  <div class="grid grid-cols-2 gap-2">
                    <Label text="Client ID">
                      <input class={field} autocomplete="off" spellcheck={false} value={cid} onInput={(e) => setCid((e.target as HTMLInputElement).value)} />
                    </Label>
                    <Label text="Client secret">
                      <input class={field} type="password" autocomplete="off" value={secret} onInput={(e) => setSecret((e.target as HTMLInputElement).value)} />
                    </Label>
                  </div>
                  <div class="grid grid-cols-2 gap-2">
                    <Label text="Scope" hint="(optional)">
                      <input class={field} spellcheck={false} value={scope} onInput={(e) => setScope((e.target as HTMLInputElement).value)} />
                    </Label>
                    <Label text="Authorization server" hint="(recommended)">
                      <input class={field} spellcheck={false} placeholder="https://auth.example.com" value={issuer} onInput={(e) => setIssuer((e.target as HTMLInputElement).value)} />
                    </Label>
                  </div>
                  <p class="text-xs text-muted-foreground">Naming the authorization server makes sure the secret is only ever sent there.</p>
                </div>
              )}
              {mode === 'oauth' && (
                <details class="group text-xs">
                  <summary class="flex w-fit cursor-pointer list-none items-center gap-1 text-muted-foreground hover:text-foreground">
                    <ChevronDown size={12} class="-rotate-90 transition-transform group-open:rotate-0" /> Advanced: use my own client
                  </summary>
                  <div class="mt-2 grid gap-2">
                    <p class="text-muted-foreground">Only needed if the server does not register apps automatically. Register Pengy there with the redirect address <code class="rounded bg-muted px-1">http://127.0.0.1:47617/callback</code>.</p>
                    <div class="grid grid-cols-2 gap-2">
                      <Label text="Client ID">
                        <input class={field} autocomplete="off" spellcheck={false} value={cid} onInput={(e) => setCid((e.target as HTMLInputElement).value)} />
                      </Label>
                      <Label text="Client secret" hint="(if it has one)">
                        <input class={field} type="password" autocomplete="off" value={secret} onInput={(e) => setSecret((e.target as HTMLInputElement).value)} />
                      </Label>
                    </div>
                    <Label text="Scope" hint="(optional)">
                      <input class={field} spellcheck={false} value={scope} onInput={(e) => setScope((e.target as HTMLInputElement).value)} />
                    </Label>
                  </div>
                </details>
              )}
            </div>
          ) : (
            target.trim() && (
              <div class="grid gap-1.5">
                <div class="text-xs font-medium">
                  Environment variables <span class="font-normal text-muted-foreground">(optional, e.g. API keys)</span>
                </div>
                {pairRows('API_KEY')}
              </div>
            )
          )}

          <p class="text-xs text-muted-foreground">
            {mode === 'oauth' && isUrl ? 'Sign-in tokens are encrypted with the macOS Keychain. ' : ''}Other secrets are kept in a private file on this Mac and never shown again.
          </p>
          <div class="flex items-center justify-end gap-2">
            <Button variant="ghost" onClick={() => (setAdding(false), setErr(''), reset())}>
              Cancel
            </Button>
            <Button disabled={busy || !name.trim() || !target.trim() || needsFields} onClick={add}>
              {busy ? 'Connecting…' : mode === 'oauth' && isUrl ? 'Add and sign in' : 'Add connector'}
            </Button>
          </div>
        </div>
      )}
      {err && (
        <div role="alert" class="flex items-start gap-1.5 rounded-md bg-danger/10 px-2.5 py-2 text-xs text-danger">
          <AlertCircle size={13} class="mt-px shrink-0" />
          <span class="select-text break-words">{err}</span>
        </div>
      )}
      {!!list?.length && !adding && (
        <div class="mt-1 flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <Plus size={13} /> Add a connector
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(invoke('mcp:reload'))}>
            <RefreshCw size={13} class={cn(busy && 'animate-spin')} /> Reconnect all
          </Button>
        </div>
      )}
    </div>
  )
}


/** An on/off switch with proper semantics, for lists where each row can be turned on or off. */
function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} class={cn('relative h-5 w-9 shrink-0 rounded-full border transition-colors disabled:opacity-40', on ? 'border-primary bg-primary' : 'bg-muted')}>
      <span class={cn('absolute left-0.5 top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow transition-transform duration-200 ease-[var(--ease)]', on && 'translate-x-4')} />
    </button>
  )
}

const area = 'w-full resize-y rounded-md border bg-card px-3 py-2 text-[13px] leading-relaxed outline-none transition-shadow placeholder:text-muted-foreground/70 focus:ring-2 focus:ring-ring'

function SkillRow({ k, busy, onToggle, onRemove }: { k: SkillInfo; busy: boolean; onToggle: (on: boolean) => void; onRemove?: () => void }) {
  const [open, setOpen] = useState(false)
  const [body, setBody] = useState<string | null>(null)
  const toggleOpen = () => {
    setOpen(!open)
    if (body === null) void invoke('skills:read', k.id).then(setBody).catch(() => setBody(''))
  }
  return (
    <div class="rounded-lg border bg-card">
      <div class="flex items-start gap-3 px-3.5 py-3">
        <div class={cn('mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md', k.enabled ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground')}>
          <Sparkles size={15} />
        </div>
        <button class="min-w-0 flex-1 text-left" onClick={toggleOpen} aria-expanded={open}>
          <div class={cn('truncate text-[13px] font-medium', !k.enabled && 'text-muted-foreground')}>{k.name}</div>
          {k.error ? <div class="mt-0.5 text-xs text-danger">{k.error}</div> : <div class={cn('mt-0.5 text-xs text-muted-foreground', !open && 'line-clamp-2')}>{k.description}</div>}
          {k.origin && <div class="mt-1 truncate font-mono text-[10px] text-muted-foreground/75">{k.origin}</div>}
        </button>
        <div class="flex shrink-0 items-center gap-2 pt-0.5">
          {!k.error && <Switch on={k.enabled} onChange={onToggle} label={`Use ${k.name}`} disabled={busy} />}
          {onRemove && <ConfirmRemove label={`Delete ${k.name}`} disabled={busy} onConfirm={onRemove} />}
        </div>
      </div>
      {open && (
        <div class="enter-soft border-t px-3.5 py-3">
          <div class="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">SKILL.md</div>
          <pre class="max-h-64 select-text overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2.5 font-mono text-xs">{body ?? 'Loading…'}</pre>
        </div>
      )}
    </div>
  )
}

function Skills() {
  const s = settings.value!
  const [list, setList] = useState<SkillInfo[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [making, setMaking] = useState(false)
  const [name, setName] = useState('')
  const [desc, setDesc] = useState('')
  const [text, setText] = useState('')
  const [where, setWhere] = useState<'user' | 'project'>('user')
  const [githubOpen, setGithubOpen] = useState(false)
  const [githubRepo, setGithubRepo] = useState('')
  const [githubRef, setGithubRef] = useState('')
  const [githubPath, setGithubPath] = useState('')
  const [githubPreview, setGithubPreview] = useState<GithubSkillPreview | null>(null)
  const run = async (p: Promise<SkillInfo[] | null>) => {
    setBusy(true)
    setErr('')
    try {
      const r = await p
      if (r) setList(r)
      return r !== null
    } catch (e) {
      setErr(errText(e))
      return false
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => void run(invoke('skills:list')), [s.workspace])
  const create = async () => {
    if (await run(invoke('skills:create', name.trim(), desc, text, where))) {
      setName('')
      setDesc('')
      setText('')
      setMaking(false)
    }
  }
  const previewGithub = async () => {
    setBusy(true)
    setErr('')
    try {
      setGithubPreview(await invoke('skills:previewGithub', githubRepo.trim(), githubRef.trim() || undefined, githubPath.trim() || undefined))
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }
  const installGithub = async () => {
    if (!githubPreview) return
    setBusy(true)
    setErr('')
    try {
      setList(await invoke('skills:installGithub', githubPreview.key, githubPreview.fingerprint))
      setGithubPreview(null)
      setGithubOpen(false)
      setGithubRepo('')
      setGithubRef('')
      setGithubPath('')
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }
  const cancelGithubPreview = () => {
    if (githubPreview) void invoke('skills:discardGithub', githubPreview.key)
    setGithubPreview(null)
  }
  const project = list?.filter((k) => k.source === 'project') ?? []
  const mine = list?.filter((k) => k.source === 'user') ?? []
  const fromPlugins = list?.filter((k) => k.source === 'plugin') ?? []
  const fromGithub = list?.filter((k) => k.source === 'github') ?? []
  const group = (title: string, hint: string | null, items: SkillInfo[]) =>
    items.length > 0 && (
      <section>
        <h4 class="mb-1.5 px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
          {title} {hint && <span class="font-normal normal-case tracking-normal">· {hint}</span>}
        </h4>
        <div class="grid gap-2">
          {items.map((k) => (
            <SkillRow key={k.id} k={k} busy={busy} onToggle={(on) => void run(invoke('skills:toggle', k.id, on))} onRemove={k.source === 'plugin' ? undefined : () => void run(invoke('skills:remove', k.id))} />
          ))}
        </div>
      </section>
    )
  return (
    <div class="grid gap-5">
      {list !== null && (
        <div class="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => setMaking(!making)} aria-expanded={making}>
            <Plus size={13} /> New skill
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => { setGithubOpen(!githubOpen); if (githubPreview) cancelGithubPreview() }} aria-expanded={githubOpen}>
            <GitFork size={13} /> Add from GitHub
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(invoke('skills:import'))}>
            <FolderInput size={13} /> Import folder…
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void invoke('skills:reveal')}>
            <FolderOpen size={13} /> Open skills folder
          </Button>
        </div>
      )}
      {githubOpen && !githubPreview && (
        <div class="enter-soft grid gap-3 rounded-lg border bg-card p-3.5">
          <p class="text-xs text-muted-foreground">Import a skill directly from a public GitHub repository. The repository does not need to be a plugin marketplace.</p>
          <Label text="GitHub repository">
            <input class={field} placeholder="owner/repository or https://github.com/owner/repository" spellcheck={false} value={githubRepo} onInput={(e) => setGithubRepo((e.target as HTMLInputElement).value)} onKeyDown={(e) => e.key === 'Enter' && githubRepo.trim() && void previewGithub()} />
          </Label>
          <div class="grid grid-cols-2 gap-2">
            <Label text="Branch, tag or commit" hint="(optional)">
              <input class={field} placeholder="main" spellcheck={false} value={githubRef} onInput={(e) => setGithubRef((e.target as HTMLInputElement).value)} />
            </Label>
            <Label text="Skill folder" hint="(optional)">
              <input class={field} placeholder="skills/my-skill" spellcheck={false} value={githubPath} onInput={(e) => setGithubPath((e.target as HTMLInputElement).value)} />
            </Label>
          </div>
          <div class="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => (setGithubOpen(false), cancelGithubPreview(), setErr(''))}>Cancel</Button>
            <Button disabled={!githubRepo.trim() || busy} onClick={() => void previewGithub()}>{busy ? 'Fetching…' : 'Review skill'}</Button>
          </div>
        </div>
      )}
      {githubPreview && (
        <div class="enter-soft grid gap-3 rounded-lg border border-primary/30 bg-card p-3.5">
          <div class="flex items-start gap-3">
            <div class="grid size-8 shrink-0 place-items-center rounded-md bg-primary/10 text-primary"><Sparkles size={15} /></div>
            <div class="min-w-0 flex-1">
              <div class="text-[13px] font-medium">Review {githubPreview.name}</div>
              <div class="mt-0.5 text-xs text-muted-foreground">{githubPreview.description}</div>
              <div class="mt-1 break-all font-mono text-[11px] text-muted-foreground">{githubPreview.repo}{githubPreview.path ? `/${githubPreview.path}` : ''}{githubPreview.ref ? ` · ${githubPreview.ref}` : ''} · {githubPreview.files} file{githubPreview.files === 1 ? '' : 's'}</div>
            </div>
          </div>
          <div class="flex justify-end gap-2">
            <Button variant="ghost" disabled={busy} onClick={cancelGithubPreview}>Cancel</Button>
            <Button disabled={busy} onClick={() => void installGithub()}>{busy ? 'Adding…' : 'Add skill'}</Button>
          </div>
        </div>
      )}
      {making && (
        <div class="enter-soft grid gap-3 rounded-lg border bg-card p-3.5">
          <div class="grid grid-cols-[11rem_1fr] gap-2">
            <Label text="Name">
              <input class={field} placeholder="weekly-report" spellcheck={false} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value.toLowerCase().replace(/\s+/g, '-'))} />
            </Label>
            <Label text="When should Pengy use it?">
              <input class={field} placeholder="Use when the user asks for a weekly status report" value={desc} onInput={(e) => setDesc((e.target as HTMLInputElement).value)} />
            </Label>
          </div>
          <Label text="What should it do?" hint="(steps, rules, examples)">
            <textarea class={cn(area, 'h-32')} placeholder={'# Weekly report\n\n1. Start with wins.\n2. Then risks and blockers.\n3. End with next steps.'} value={text} onInput={(e) => setText((e.target as HTMLTextAreaElement).value)} />
          </Label>
          <div class="flex flex-wrap items-center gap-3">
            <div role="radiogroup" aria-label="Where to keep it" class="flex gap-1.5">
              {([['user', 'For me, everywhere'], ['project', `Only in ${baseName(s.workspace) ?? 'this folder'}`]] as const).map(([id, label]) => (
                <button key={id} role="radio" aria-checked={where === id} disabled={id === 'project' && !s.workspace} class={cn('h-7 rounded-md border px-2.5 text-xs transition-colors disabled:opacity-40', where === id ? 'border-primary bg-primary/10 font-medium text-primary' : 'hover:bg-accent')} onClick={() => setWhere(id)}>
                  {label}
                </button>
              ))}
            </div>
            <div class="ml-auto flex gap-2">
              <Button variant="ghost" onClick={() => (setMaking(false), setErr(''))}>
                Cancel
              </Button>
              <Button disabled={busy || !name.trim() || !desc.trim()} onClick={create}>
                Create skill
              </Button>
            </div>
          </div>
        </div>
      )}
      {err && (
        <div role="alert" class="flex items-start gap-1.5 rounded-md bg-danger/10 px-2.5 py-2 text-xs text-danger">
          <AlertCircle size={13} class="mt-px shrink-0" />
          <span class="select-text break-words">{err}</span>
        </div>
      )}
      {list === null && busy && <div class="py-6 text-center text-xs text-muted-foreground">Loading skills…</div>}
      {list?.length === 0 && !making && (
        <div class="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center">
          <Sparkles size={22} class="text-muted-foreground" />
          <div>
            <div class="text-[13px] font-medium">No skills yet</div>
            <div class="mx-auto mt-0.5 max-w-sm text-xs text-muted-foreground">A skill is a short set of instructions for one kind of job, such as writing a report your way. Pengy sees each skill's description and opens the full text only when a task matches.</div>
          </div>
        </div>
      )}
      {group(`In ${baseName(s.workspace) ?? 'this folder'}`, 'travels with the project', project)}
      {group('Yours', 'available in every folder', mine)}
      {group('From GitHub', 'installed from a repository', fromGithub)}
      {group('From plugins', 'turn a whole plugin off in Plugins', fromPlugins)}
      {!!list?.length && <p class="px-1 text-xs text-muted-foreground">Skills you turn off stay installed but are hidden from Pengy. Changes apply from your next message.</p>}
    </div>
  )
}

function Instructions() {
  const s = settings.value!
  const [saved, setSaved] = useState(s.instructions)
  const [draft, setDraft] = useState(s.instructions)
  const [proj, setProj] = useState<ProjectInstructions | null | undefined>(undefined)
  const [pdraft, setPdraft] = useState('')
  const [busy, setBusy] = useState<'g' | 'p' | null>(null)
  const [err, setErr] = useState('')
  const [flash, setFlash] = useState<'g' | 'p' | null>(null)
  useEffect(() => {
    void invoke('instructions:project').then((p) => (setProj(p), setPdraft(p?.content ?? '')))
  }, [s.workspace])
  const done = (w: 'g' | 'p') => (setFlash(w), setTimeout(() => setFlash(null), 1600))
  const saveGlobal = async () => {
    setBusy('g')
    setErr('')
    try {
      settings.value = await invoke('instructions:setGlobal', draft)
      setSaved(draft)
      done('g')
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(null)
    }
  }
  const saveProject = async () => {
    setBusy('p')
    setErr('')
    try {
      const r = await invoke('instructions:saveProject', pdraft)
      setProj(r)
      setPdraft(r?.content ?? pdraft)
      done('p')
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(null)
    }
  }
  const submitKey = (fn: () => void) => (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && e.key === 'Enter' && (e.preventDefault(), fn())
  const gDirty = draft !== saved
  const pDirty = pdraft !== (proj?.content ?? '')
  const bar = (dirty: boolean, which: 'g' | 'p', onSave: () => void, onDiscard: () => void) => (
    <div class="mt-2 flex h-7 items-center gap-2">
      {flash === which ? (
        <span class="flex items-center gap-1 text-xs text-success">
          <Check size={13} class="pop" /> Saved
        </span>
      ) : (
        <>
          <Button size="sm" disabled={!dirty || busy !== null} onClick={onSave}>
            {busy === which ? 'Saving…' : 'Save'}
          </Button>
          {dirty && (
            <Button size="sm" variant="ghost" onClick={onDiscard}>
              Discard
            </Button>
          )}
          {dirty && <span class="text-xs text-muted-foreground">⌘↵ to save</span>}
        </>
      )}
    </div>
  )
  return (
    <div class="grid gap-7">
      {err && (
        <div role="alert" class="flex items-start gap-1.5 rounded-md bg-danger/10 px-2.5 py-2 text-xs text-danger">
          <AlertCircle size={13} class="mt-px shrink-0" />
          <span class="select-text break-words">{err}</span>
        </div>
      )}
      <section>
        <div class="flex items-baseline justify-between">
          <h4 class="text-[13px] font-medium">For every task</h4>
          <span class={cn('text-xs tabular-nums', draft.length > 20_000 ? 'text-danger' : 'text-muted-foreground')}>{draft.length.toLocaleString()} / 20,000</span>
        </div>
        <p class="mb-2 mt-0.5 text-xs text-muted-foreground">Your role, tone, and anything you would otherwise repeat. Applies in every folder.</p>
        <textarea class={cn(area, 'h-40')} aria-label="Instructions for every task" placeholder={'I am a product manager. Keep answers short and lead with the conclusion.\nUse plain language, no jargon.\nAsk before sending anything outside this Mac.'} value={draft} onInput={(e) => setDraft((e.target as HTMLTextAreaElement).value)} onKeyDown={submitKey(saveGlobal)} />
        {bar(gDirty && draft.length <= 20_000, 'g', saveGlobal, () => setDraft(saved))}
      </section>
      <section>
        <div class="flex items-baseline justify-between">
          <h4 class="text-[13px] font-medium">For {baseName(s.workspace) ?? 'this folder'}</h4>
          {proj && <span class="text-xs text-muted-foreground">{proj.exists ? 'AGENTS.md' : 'No AGENTS.md yet'}</span>}
        </div>
        {proj === undefined ? null : proj === null ? (
          <div class="mt-2 rounded-lg border border-dashed px-4 py-6 text-center text-xs text-muted-foreground">Link a folder to the active project to edit its AGENTS.md file. Non-folder project instructions can be edited in Project settings.</div>
        ) : (
          <>
            <p class="mb-2 mt-0.5 text-xs text-muted-foreground">
              Rules for this project, such as conventions or how to run things. Saved as <code class="rounded bg-muted px-1">AGENTS.md</code> in the folder, so it travels with the project and other tools can read it too.
            </p>
            <textarea class={cn(area, 'h-36')} aria-label="Instructions for this folder" placeholder={'Use TypeScript strict mode.\nRun npm test before saying a change is done.\nNever edit files under /generated.'} value={pdraft} onInput={(e) => setPdraft((e.target as HTMLTextAreaElement).value)} onKeyDown={submitKey(saveProject)} />
            {bar(pDirty && pdraft.length <= 20_000, 'p', saveProject, () => setPdraft(proj.content))}
          </>
        )}
      </section>
      <p class="text-xs text-muted-foreground">Your current request always comes first. Changes apply from your next message.</p>
    </div>
  )
}

function ForgetAll({ onConfirm }: { onConfirm: () => void }) {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 3000)
    return () => clearTimeout(t)
  }, [armed])
  return armed ? (
    <Button size="sm" variant="danger" onClick={() => (setArmed(false), onConfirm())} onBlur={() => setArmed(false)} autofocus>
      Confirm: forget everything
    </Button>
  ) : (
    <Button size="sm" variant="ghost" onClick={() => setArmed(true)}>
      Forget everything
    </Button>
  )
}

function Memory() {
  const [notes, setNotes] = useState<MemoryNote[] | null>(null)
  const [err, setErr] = useState('')
  const run = async (p: Promise<MemoryNote[]>) => {
    try {
      setNotes(await p)
      setErr('')
    } catch (e) {
      setErr(errText(e))
    }
  }
  useEffect(() => void run(invoke('memory:list')), [])
  if (!notes) return <div class="py-6 text-center text-xs text-muted-foreground">{err || 'Loading…'}</div>
  return (
    <div class="grid gap-3">
      {err && <div role="alert" class="rounded-md bg-danger/10 px-2.5 py-2 text-xs text-danger">{err}</div>}
      {notes.length === 0 ? (
        <div class="flex flex-col items-center gap-2 rounded-lg border border-dashed px-6 py-10 text-center">
          <Brain size={22} class="text-muted-foreground" />
          <div class="text-[13px] font-medium">Nothing remembered yet</div>
          <div class="max-w-sm text-xs text-muted-foreground">When you tell Pengy something lasting, like how you like answers written, it can keep a short note here. In Ask and Edits modes it asks before saving one.</div>
        </div>
      ) : (
        <>
          <div class="grid gap-1.5">
            {notes.map((n) => (
              <div key={n.id} class="flex items-center gap-3 rounded-lg border bg-card px-3.5 py-2.5">
                <div class="min-w-0 flex-1">
                  <div class="select-text text-[13px]">{n.text}</div>
                  <div class="text-[11px] text-muted-foreground">{ago(n.at)}</div>
                </div>
                <ConfirmRemove label="Forget this" onConfirm={() => void run(invoke('memory:remove', n.id))} />
              </div>
            ))}
          </div>
          <div class="flex justify-end">
            <ForgetAll onConfirm={() => void run(invoke('memory:clear'))} />
          </div>
        </>
      )}
    </div>
  )
}

const OFFICIAL = 'anthropics/claude-plugins-official'

const Mark = ({ name }: { name: string }) => (
  <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted text-[13px] font-semibold uppercase text-muted-foreground">{name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2)}</div>
)

function PluginRow({ p, onOpen }: { p: CatalogPlugin; onOpen: () => void }) {
  return (
    <button class={cn('flex w-full items-start gap-3 rounded-lg border bg-card px-3.5 py-3 text-left transition-colors hover:bg-accent/50', p.unsupported && 'opacity-60')} onClick={onOpen}>
      <Mark name={p.displayName ?? p.name} />
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-2">
          <span class="truncate text-[13px] font-medium">{p.displayName ?? p.name}</span>
          {p.category && <span class="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{p.category}</span>}
        </div>
        <div class="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{p.description || 'No description.'}</div>
        <div class="mt-1 text-[11px] text-muted-foreground/80">{[p.author, p.version && `v${p.version}`].filter(Boolean).join(' · ')}</div>
      </div>
      <div class="shrink-0 pt-0.5 text-xs">
        {p.updateAvailable ? <span class="rounded-md bg-primary px-2 py-1 font-medium text-primary-foreground">Update</span> : p.installed ? <span class="flex items-center gap-1 text-success"><Check size={13} /> Installed</span> : p.unsupported ? <span class="text-muted-foreground" title={p.unsupported}>Unavailable</span> : <span class="rounded-md border px-2 py-1 font-medium">View</span>}
      </div>
    </button>
  )
}

function PluginDetail({ p, onBack, onDone }: { p: CatalogPlugin | InstalledPlugin; onBack: () => void; onDone: (s: PluginsState) => void }) {
  const [pv, setPv] = useState<PluginPreview | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [agree, setAgree] = useState(false)
  useEffect(() => {
    let dead = false
    invoke('plugins:inspect', p.key).then((r) => !dead && setPv(r), (e) => !dead && setErr(errText(e)))
    return () => {
      dead = true
      void invoke('plugins:discard', p.key)
    }
  }, [p.key])
  const programs = pv?.connectors.filter((c) => c.kind === 'command') ?? []
  const nothing = !!pv && !pv.skills.length && !pv.connectors.length
  const install = async () => {
    if (!pv) return
    setBusy(true)
    setErr('')
    try {
      onDone(await invoke('plugins:install', p.key, pv.fingerprint))
    } catch (e) {
      setErr(errText(e))
      setBusy(false)
    }
  }
  const updating = !!pv?.installedVersion
  return (
    <div class="grid gap-4">
      <button class="flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground" onClick={onBack}>
        <ChevronDown size={13} class="rotate-90" /> All plugins
      </button>
      <div class="flex items-start gap-3">
        <Mark name={(p as CatalogPlugin).displayName ?? p.name} />
        <div class="min-w-0 flex-1">
          <h3 class="text-[15px] font-semibold">{(p as CatalogPlugin).displayName ?? p.name}</h3>
          <div class="text-xs text-muted-foreground">{[pv?.author ?? p.author, pv?.version && `v${pv.version}`, p.marketplace].filter(Boolean).join(' · ')}</div>
        </div>
        {pv?.homepage && (
          <a href={pv.homepage} target="_blank" rel="noreferrer" class="flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
            Website <ExternalLink size={12} />
          </a>
        )}
      </div>
      <p class="text-[13px]">{pv?.description || p.description}</p>

      {!pv && !err && <div class="animate-pulse rounded-lg border border-dashed px-4 py-8 text-center text-xs text-muted-foreground">Fetching the plugin so you can see what is in it…</div>}
      {err && (
        <div role="alert" class="flex items-start gap-1.5 rounded-md bg-danger/10 px-2.5 py-2 text-xs text-danger">
          <AlertCircle size={13} class="mt-px shrink-0" />
          <span class="select-text break-words">{err}</span>
        </div>
      )}

      {pv && (
        <>
          <div class="grid gap-4 rounded-lg border bg-card p-3.5">
            <section>
              <h4 class="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Skills · {pv.skills.length}</h4>
              {pv.skills.length === 0 ? (
                <div class="text-xs text-muted-foreground">None.</div>
              ) : (
                <ul class="grid gap-1.5">
                  {pv.skills.map((k) => (
                    <li key={k.name} class="text-xs">
                      <span class="font-medium">{k.name}</span> <span class="text-muted-foreground">{k.description}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section>
              <h4 class="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Connectors · {pv.connectors.length}</h4>
              {pv.connectors.length === 0 ? (
                <div class="text-xs text-muted-foreground">None.</div>
              ) : (
                <ul class="grid gap-1.5">
                  {pv.connectors.map((c) => (
                    <li key={c.name} class="text-xs">
                      <span class="font-medium">{c.name}</span> <span class="text-muted-foreground">{c.kind === 'command' ? 'runs a program' : 'remote server'}</span>
                      <code class="mt-0.5 block select-text break-all rounded bg-muted px-1.5 py-1 font-mono text-[11px]">{c.target}</code>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {pv.unsupported.length > 0 && (
              <section>
                <h4 class="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Not used by Pengy yet</h4>
                <div class="flex flex-wrap gap-1">
                  {pv.unsupported.map((u) => (
                    <span key={u} class="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{u}</span>
                  ))}
                </div>
              </section>
            )}
          </div>
          {pv.warnings.map((w) => (
            <div key={w} class="flex items-start gap-1.5 rounded-md bg-warning/10 px-2.5 py-2 text-xs">
              <AlertCircle size={13} class="mt-px shrink-0 text-warning" />
              <span>{w}</span>
            </div>
          ))}
          {programs.length > 0 && (
            <label class="flex cursor-pointer items-start gap-2.5 rounded-md border border-warning/40 bg-warning/10 px-3 py-2.5 text-xs">
              <input type="checkbox" class="mt-0.5" checked={agree} onChange={(e) => setAgree((e.target as HTMLInputElement).checked)} />
              <span>
                This plugin starts {programs.length === 1 ? 'a program' : `${programs.length} programs`} on your Mac when it is on, with your permissions. Only install plugins from people you trust. Tools it adds still ask before they run.
              </span>
            </label>
          )}
          <div class="flex items-center justify-end gap-2">
            <Button variant="ghost" onClick={onBack}>
              Cancel
            </Button>
            <Button disabled={busy || nothing || (programs.length > 0 && !agree)} onClick={install}>
              {busy ? 'Installing…' : updating ? `Update to v${pv.version ?? 'latest'}` : 'Install'}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

function Plugins({ tab, onTabChange }: { tab: 'discover' | 'installed'; onTabChange: (tab: 'discover' | 'installed') => void }) {
  const [st, setSt] = useState<PluginsState | null>(null)
  const [q, setQ] = useState('')
  const [cat, setCat] = useState('')
  const [limit, setLimit] = useState(30)
  const [detail, setDetail] = useState<(CatalogPlugin | InstalledPlugin) | null>(null)
  const [mkts, setMkts] = useState(false)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState('')
  const call = async (what: string, p: Promise<PluginsState>) => {
    setBusy(what)
    setErr('')
    try {
      setSt(await p)
      return true
    } catch (e) {
      setErr(errText(e))
      return false
    } finally {
      setBusy(null)
    }
  }
  useEffect(() => void call('load', invoke('plugins:state')), [])
  const addMkt = async (value: string) => {
    if (await call('add', invoke('plugins:addMarketplace', value))) (setInput(''), setMkts(false))
  }

  if (!st) return <div class="py-6 text-center text-xs text-muted-foreground">{err || 'Loading…'}</div>

  if (detail)
    return (
      <PluginDetail
        p={detail}
        onBack={() => setDetail(null)}
        onDone={(s) => (setSt(s), setDetail(null), onTabChange('installed'))}
      />
    )

  const errBox = err && (
    <div role="alert" class="flex items-start gap-1.5 rounded-md bg-danger/10 px-2.5 py-2 text-xs text-danger">
      <AlertCircle size={13} class="mt-px shrink-0" />
      <span class="select-text break-words">{err}</span>
    </div>
  )
  const addForm = (
    <div class="flex gap-2">
      <input class={field} placeholder="owner/repository, or an https address ending in .json" spellcheck={false} aria-label="Marketplace" value={input} onInput={(e) => setInput((e.target as HTMLInputElement).value)} onKeyDown={(e) => e.key === 'Enter' && input.trim() && addMkt(input)} />
      <Button class="h-9" disabled={!input.trim() || busy !== null} onClick={() => addMkt(input)}>
        {busy === 'add' ? 'Adding…' : 'Add'}
      </Button>
    </div>
  )

  if (tab === 'discover' && !st.marketplaces.length)
    return (
      <div class="grid gap-4">
        <div class="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center">
          <Store size={22} class="text-muted-foreground" />
          <div>
            <div class="text-[13px] font-medium">Add a marketplace to browse plugins</div>
            <div class="mx-auto mt-0.5 max-w-sm text-xs text-muted-foreground">A marketplace is a catalog of plugins kept on GitHub. Each plugin can bring skills and connectors; you see what is inside before anything is installed.</div>
          </div>
          <Button disabled={busy !== null} onClick={() => addMkt(OFFICIAL)}>
            {busy === 'add' ? 'Fetching the catalog…' : "Add Anthropic's marketplace"}
          </Button>
        </div>
        <div>
          <div class="mb-1.5 text-xs font-medium">Or add your own</div>
          {addForm}
        </div>
        {errBox}
        {st.installed.length > 0 && <p class="text-xs text-muted-foreground">You have {st.installed.length} installed plugin{st.installed.length === 1 ? '' : 's'}; their marketplace was removed.</p>}
      </div>
    )

  const cats = [...new Set(st.catalog.map((c) => c.category).filter(Boolean))] as string[]
  const needle = q.trim().toLowerCase()
  const hits = st.catalog.filter((c) => (!cat || c.category === cat) && (!needle || `${c.name} ${c.displayName ?? ''} ${c.description} ${c.author ?? ''} ${(c.tags ?? []).join(' ')}`.toLowerCase().includes(needle)))
  const toggle = (k: string, on: boolean) => void call('toggle', invoke('plugins:toggle', k, on))
  return (
    <div class="grid gap-3.5">
      <div class="flex items-center justify-end">
        <Button size="sm" variant="ghost" aria-expanded={mkts} onClick={() => setMkts(!mkts)}>
          <Store size={13} /> Marketplaces · {st.marketplaces.length}
        </Button>
      </div>

      {mkts && (
        <div class="enter-soft grid gap-3 rounded-lg border bg-card p-3.5">
          <div class="grid gap-2">
            {st.marketplaces.map((m) => (
              <div key={m.name} class="flex items-center gap-3">
                <div class="min-w-0 flex-1">
                  <div class="truncate text-[13px] font-medium">{m.name}</div>
                  <div class="truncate text-xs text-muted-foreground">{m.source} · {m.pluginCount} plugins · updated {ago(m.updatedAt)}</div>
                </div>
                <Button size="icon" variant="ghost" disabled={busy !== null} aria-label={`Refresh ${m.name}`} title="Check for new plugins and versions" onClick={() => void call('refresh', invoke('plugins:refreshMarketplace', m.name))}>
                  <RotateCw size={14} class={cn(busy === 'refresh' && 'animate-spin')} />
                </Button>
                <ConfirmRemove label={`Remove ${m.name}`} disabled={busy !== null} onConfirm={() => void call('rm', invoke('plugins:removeMarketplace', m.name))} />
              </div>
            ))}
          </div>
          <div class="border-t pt-3">{addForm}</div>
        </div>
      )}
      {errBox}

      {tab === 'discover' ? (
        <>
          <div class="relative">
            <Search size={14} class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input class={cn(field, 'pl-9')} placeholder={`Search ${st.catalog.length} plugins`} aria-label="Search plugins" value={q} onInput={(e) => (setQ((e.target as HTMLInputElement).value), setLimit(30))} />
          </div>
          {cats.length > 1 && (
            <div class="flex flex-wrap gap-1.5">
              {['', ...cats].map((c) => (
                <button key={c} aria-pressed={cat === c} class={cn('h-6 rounded-full border px-2.5 text-[11px] transition-colors', cat === c ? 'border-primary bg-primary/10 text-primary' : 'hover:bg-accent')} onClick={() => (setCat(c), setLimit(30))}>
                  {c || 'All'}
                </button>
              ))}
            </div>
          )}
          <div class="grid gap-2">
            {hits.slice(0, limit).map((c) => (
              <PluginRow key={c.key} p={c} onOpen={() => (c.unsupported && !c.installed ? setErr(`${c.displayName ?? c.name}: ${c.unsupported}`) : setDetail(c))} />
            ))}
            {hits.length === 0 && <div class="py-8 text-center text-xs text-muted-foreground">Nothing matches “{q}”.</div>}
            {hits.length > limit && (
              <Button variant="outline" class="mx-auto" onClick={() => setLimit(limit + 30)}>
                Show more ({hits.length - limit})
              </Button>
            )}
          </div>
        </>
      ) : st.installed.length === 0 ? (
        <div class="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center">
          <Puzzle size={22} class="text-muted-foreground" />
          <div class="text-[13px] font-medium">No plugins installed</div>
          <Button size="sm" variant="outline" onClick={() => onTabChange('discover')}>
            Browse plugins
          </Button>
        </div>
      ) : (
        <div class="grid gap-2">
          {st.installed.map((i) => {
            const upd = st.catalog.find((c) => c.key === i.key)?.updateAvailable
            return (
              <div key={i.key} class="flex items-center gap-3 rounded-lg border bg-card px-3.5 py-3">
                <Mark name={i.displayName ?? i.name} />
                <button class="min-w-0 flex-1 text-left" onClick={() => setDetail(i)}>
                  <div class={cn('truncate text-[13px] font-medium', !i.enabled && 'text-muted-foreground')}>{i.displayName ?? i.name}</div>
                  <div class="truncate text-xs text-muted-foreground">{[i.version && `v${i.version}`, `${i.skills} skill${i.skills === 1 ? '' : 's'}`, `${i.connectors} connector${i.connectors === 1 ? '' : 's'}`, i.marketplace].filter(Boolean).join(' · ')}</div>
                </button>
                {upd && (
                  <Button size="sm" onClick={() => setDetail(i)}>
                    Update
                  </Button>
                )}
                <Switch on={i.enabled} onChange={(v) => toggle(i.key, v)} label={`Use ${i.name}`} disabled={busy !== null} />
                <ConfirmRemove label={`Uninstall ${i.name}`} disabled={busy !== null} onConfirm={() => void call('rm', invoke('plugins:uninstall', i.key))} />
              </div>
            )
          })}
          <p class="px-1 text-xs text-muted-foreground">A plugin that is off keeps its files but gives Pengy no skills or connectors. Changes apply from your next message.</p>
        </div>
      )}
    </div>
  )
}

const PRESETS = [32_000, 128_000, 200_000, 1_000_000]
const tokens = (n: number) => (n >= 1_000_000 ? `${n / 1_000_000}M` : `${n / 1000}k`)

function WebSearchSettings() {
  const s = settings.value!
  const cur = SEARCH_PROVIDERS.find((p) => p.id === s.search.provider) ?? SEARCH_PROVIDERS[0]
  const [keyDraft, setKeyDraft] = useState('')
  const [urlDraft, setUrlDraft] = useState(s.search.searxngUrl)
  const [busy, setBusy] = useState(false)
  useEffect(() => setUrlDraft(s.search.searxngUrl), [s.search.searxngUrl])
  const select = (provider: SearchProviderId) => void invoke('settings:setSearch', { provider }).then((r) => (settings.value = r))
  const saveKey = async () => {
    if (!keyDraft.trim() || busy) return
    setBusy(true)
    try {
      settings.value = await invoke('settings:setSearchKey', cur.id, keyDraft)
      setKeyDraft('')
      notice.value = null
    } catch (e: any) {
      notice.value = e?.message ?? String(e)
    } finally {
      setBusy(false)
    }
  }
  const clearKey = async () => {
    settings.value = await invoke('settings:clearSearchKey', cur.id)
  }
  const saveUrl = async () => {
    settings.value = await invoke('settings:setSearch', { searxngUrl: urlDraft })
  }
  return (
    <section>
      <h4 class="text-[13px] font-medium">Web search</h4>
      <p class="mt-0.5 text-xs text-muted-foreground">Choose how Pengy searches the web. API keys are stored securely on this Mac and never sent to the UI.</p>
      <div class="mt-3 space-y-3 rounded-lg border bg-card p-3.5">
        <div class="flex flex-wrap gap-1.5">
          {SEARCH_PROVIDERS.map((p) => (
            <button
              key={p.id}
              class={cn('h-7 rounded-md border px-2.5 text-xs transition-colors', cur.id === p.id ? 'border-primary bg-primary/10 text-primary' : 'hover:bg-accent')}
              aria-pressed={cur.id === p.id}
              onClick={() => select(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>
        <p class="text-xs text-muted-foreground">{cur.docs}</p>
        {cur.needsKey && (
          <div class="space-y-2">
            <div class="flex items-center gap-2 text-xs text-muted-foreground">
              <Dot on={s.search.keys[cur.id]} />
              <span>{s.search.keys[cur.id] ? 'API key saved' : 'No API key saved yet'}</span>
              {s.search.keys[cur.id] && (
                <Button size="sm" variant="ghost" class="ml-auto h-6 px-2 text-xs" onClick={() => void clearKey()}>
                  Remove key
                </Button>
              )}
            </div>
            <div class="flex gap-2">
              <input
                class={cn(field, 'h-8 text-xs')}
                type="password"
                autocomplete="off"
                spellcheck={false}
                placeholder={`API key (${cur.hint})`}
                value={keyDraft}
                onInput={(e) => setKeyDraft((e.target as HTMLInputElement).value)}
                onKeyDown={(e) => e.key === 'Enter' && void saveKey()}
              />
              <Button size="sm" disabled={!keyDraft.trim() || busy} onClick={() => void saveKey()}>
                {s.search.keys[cur.id] ? 'Replace' : 'Save'}
              </Button>
            </div>
          </div>
        )}
        {cur.needsUrl && (
          <div class="flex gap-2">
            <input
              class={cn(field, 'h-8 text-xs')}
              type="url"
              spellcheck={false}
              placeholder={cur.hint}
              value={urlDraft}
              onInput={(e) => setUrlDraft((e.target as HTMLInputElement).value)}
              onBlur={() => void saveUrl()}
              onKeyDown={(e) => e.key === 'Enter' && void saveUrl()}
            />
            <Button size="sm" variant="outline" onClick={() => void saveUrl()}>
              Save URL
            </Button>
          </div>
        )}
      </div>
    </section>
  )
}

function Advanced() {
  const s = settings.value!
  const model = s.activeModel
  const cur = s.contextLimits[model] ?? 0
  const [v, setV] = useState('')
  useEffect(() => setV(cur ? String(cur) : ''), [model, cur])
  const set = (n: number) => void invoke('settings:setContextLimit', model, n).then((r) => (settings.value = r))
  const setSandbox = (patch: Partial<typeof s.sandbox>) => void updateSettings({ sandbox: { ...s.sandbox, ...patch } })
  return (
    <div class="space-y-6">
      <section>
        <h4 class="text-[13px] font-medium">Command sandbox</h4>
        <p class="mt-0.5 text-xs text-muted-foreground">Confine shell commands to the task workspace and hide sensitive host files ({s.sandboxAvailable ? s.sandboxLabel ?? 'available' : 'unavailable on this platform'}).</p>
        <div class="mt-3 divide-y rounded-lg border bg-card">
          <div class="flex items-center gap-3 px-3.5 py-3">
            <div class="min-w-0 flex-1">
              <div class="text-[13px] font-medium">Enable command sandbox</div>
              <div class="text-xs text-muted-foreground">
                {s.sandboxAvailable
                  ? 'Writes are limited to the workspace and temp folder; credentials and Pengy secrets are hidden.'
                  : 'No sandbox engine is available. Commands will fail unless you turn this off or approve them unsandboxed.'}
              </div>
            </div>
            <Switch on={s.sandbox.enabled} onChange={(enabled) => setSandbox({ enabled })} label="Enable command sandbox" />
          </div>
          <div class="flex items-center gap-3 px-3.5 py-3">
            <div class="min-w-0 flex-1">
              <div class={cn('text-[13px] font-medium', !s.sandbox.enabled && 'text-muted-foreground')}>Allow network access</div>
              <div class="text-xs text-muted-foreground">Off by default. When off, commands that need the internet ask for your permission once.</div>
            </div>
            <Switch on={s.sandbox.network} onChange={(network) => setSandbox({ network })} label="Allow network access" disabled={!s.sandbox.enabled} />
          </div>
        </div>
      </section>
      <WebSearchSettings />
      <section>
        <h4 class="text-[13px] font-medium">Context window</h4>
        <p class="mt-0.5 text-xs text-muted-foreground">Pengy summarizes older messages once a conversation reaches about three quarters of this. Leave it automatic unless a model reports the wrong size (minimum 16,000).</p>
        <div class="mt-3 rounded-lg border bg-card p-3.5">
          {model ? (
            <>
              <div class="mb-2.5 text-xs text-muted-foreground">
                For <span class="font-mono text-foreground">{model.split(':').slice(1).join(':')}</span>
              </div>
              <div class="flex flex-wrap items-center gap-1.5">
                <button class={cn('h-7 rounded-md border px-2.5 text-xs transition-colors', !cur ? 'border-primary bg-primary/10 text-primary' : 'hover:bg-accent')} aria-pressed={!cur} onClick={() => set(0)}>
                  Automatic
                </button>
                {PRESETS.map((n) => (
                  <button key={n} class={cn('h-7 rounded-md border px-2.5 text-xs transition-colors', cur === n ? 'border-primary bg-primary/10 text-primary' : 'hover:bg-accent')} aria-pressed={cur === n} onClick={() => set(n)}>
                    {tokens(n)}
                  </button>
                ))}
                <input class={cn(field, 'ml-1 h-7 w-28 text-xs')} inputMode="numeric" placeholder="Custom" aria-label="Custom token limit" value={PRESETS.includes(cur) ? '' : v} onInput={(e) => setV((e.target as HTMLInputElement).value)} onBlur={() => v && set(Number(v.replace(/[^\d]/g, '')) || 0)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
              </div>
            </>
          ) : (
            <div class="text-xs text-muted-foreground">Choose a model first.</div>
          )}
        </div>
      </section>
    </div>
  )
}

export function SettingsDialog() {
  const s = settings.value
  const open = settingsOpen.value
  useEffect(() => {
    if (!open) return
    overlays.value++ // hides the native browser view, which would paint over the dialog
    notice.value = null
    return () => void overlays.value--
  }, [open])
  if (!s) return null
  const tab = TABS.find((t) => t.id === settingsTab.value) ?? TABS[0]
  return (
    <D.Root open={open} onOpenChange={(o) => (settingsOpen.value = o)}>
      <D.Portal>
        <D.Overlay class="fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px] data-[state=open]:animate-[fade-in_0.2s_var(--ease)]" />
        <D.Content aria-describedby={undefined} class="fixed left-1/2 top-1/2 z-50 flex h-[640px] max-h-[90vh] w-[880px] max-w-[94vw] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-2xl outline-none data-[state=open]:animate-[fade-up_0.28s_var(--ease)]">
          <T.Root orientation="vertical" value={tab.id} onValueChange={(v) => ((settingsTab.value = v as typeof tab.id), (notice.value = null))} class="flex min-h-0 w-full">
            <nav class="flex w-52 shrink-0 flex-col gap-0.5 border-r bg-sidebar p-3">
              <D.Title class="px-2.5 pb-3 pt-1 text-[15px] font-semibold">Settings</D.Title>
              <T.List aria-label="Settings sections" class="flex flex-col gap-0.5">
                {TABS.map((t, i) => (
                  <Fragment key={t.id}>
                    {(i === 0 || TABS[i - 1].group !== t.group) && <div class={cn('px-2.5 pb-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground/80', i > 0 && 'pt-3')}>{t.group}</div>}
                    <T.Trigger value={t.id} class="flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=active]:bg-accent data-[state=active]:font-medium data-[state=active]:text-foreground">
                      <t.icon size={15} />
                      {t.label}
                    </T.Trigger>
                  </Fragment>
                ))}
              </T.List>
              <div class="mt-auto px-2.5 pb-1 text-[11px] text-muted-foreground">Esc to close</div>
            </nav>
            <div class="flex min-w-0 flex-1 flex-col">
              <header class="flex items-start gap-3 border-b px-6 py-4">
                <div class="flex-1">
                  <h2 class="text-[15px] font-semibold">{tab.label}</h2>
                  <p class="mt-0.5 text-[13px] text-muted-foreground">{tab.blurb}</p>
                </div>
                <D.Close asChild>
                  <Button variant="ghost" size="icon" aria-label="Close settings">
                    <X size={15} />
                  </Button>
                </D.Close>
              </header>
              <div class="scroll-y min-h-0 flex-1 select-text px-6 py-5">
                {notice.value && (
                  <div role="alert" class="mb-3 flex items-start gap-2 rounded-md bg-danger/10 px-3 py-2 text-xs text-danger">
                    <AlertCircle size={14} class="mt-px shrink-0" />
                    <span class="flex-1 break-words">{notice.value}</span>
                    <button class="shrink-0 opacity-70 hover:opacity-100" aria-label="Dismiss" onClick={() => (notice.value = null)}>
                      <X size={13} />
                    </button>
                  </div>
                )}
                <T.Content value="providers" class="outline-none"><Providers /></T.Content>
                <T.Content value="models" class="outline-none"><Models /></T.Content>
                <T.Content value="memory" class="outline-none"><Memory /></T.Content>
                <T.Content value="instructions" class="outline-none"><Instructions /></T.Content>
                <T.Content value="advanced" class="outline-none"><Advanced /></T.Content>
              </div>
            </div>
          </T.Root>
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}

type PluginSection = 'discover' | 'installed' | 'connectors' | 'skills'

export function PluginsWorkspace() {
  const section = pluginSection.value
  const sections = [
    { id: 'discover', label: 'Discover', icon: Store, description: 'Find plugins from your marketplaces. Review what each one contains before installing.' },
    { id: 'installed', label: 'Installed', icon: Puzzle, description: 'Manage plugin bundles and the skills and connectors they provide.' },
    { id: 'connectors', label: 'Connectors', icon: Plug, description: 'Connect tools and services for Pengy to use in your tasks.' },
    { id: 'skills', label: 'Skills', icon: Sparkles, description: 'Reusable instructions that Pengy can apply when a task matches.' }
  ] as const
  if (!settings.value) return <main class="grid min-w-0 flex-1 place-items-center text-xs text-muted-foreground">Loading plugins…</main>
  return (
    <main class="flex min-w-0 flex-1 flex-col bg-background">
      <div class="drag h-12 shrink-0" />
      <div class="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col px-8">
        <div class="mb-4 flex shrink-0 items-center gap-3">
          <div class="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><Puzzle size={17} /></div>
          <div>
            <h1 class="text-lg font-semibold tracking-tight">Plugins</h1>
            <p class="mt-0.5 text-[13px] text-muted-foreground">Discover and manage skills, connectors, and plugin bundles.</p>
          </div>
        </div>
        <Tabs value={section} onValueChange={(value) => (pluginSection.value = value as PluginSection)} class="flex min-h-0 flex-1 flex-col">
          <TabsList aria-label="Plugin sections" class="w-fit shrink-0">
            {sections.map((s) => (
              <TabsTrigger key={s.id} value={s.id}>
                <s.icon size={14} /> {s.label}
              </TabsTrigger>
            ))}
          </TabsList>
          {sections.map((s) => (
            <TabsContent key={s.id} value={s.id} class="scroll-y min-h-0 flex-1 py-5">
              <div class="mb-4">
                <h2 class="text-[15px] font-semibold">{s.label}</h2>
                <p class="mt-0.5 text-xs text-muted-foreground">{s.description}</p>
              </div>
              {s.id === 'discover' || s.id === 'installed' ? <Plugins tab={s.id} onTabChange={(tab) => (pluginSection.value = tab)} /> : s.id === 'connectors' ? <Connectors /> : <Skills />}
            </TabsContent>
          ))}
        </Tabs>
      </div>
    </main>
  )
}
