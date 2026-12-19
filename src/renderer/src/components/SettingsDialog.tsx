import { Check, KeyRound, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-preact'
import { useEffect, useState } from 'preact/hooks'
import { PROVIDERS, type McpServerInfo, type ProviderId } from '../../../shared/ipc'
import { clearKey, connectOllama, invoke, saveKey, settings, settingsOpen, updateSettings } from '@/state'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'
import { Modal } from './ui/dialog'

const field = 'h-8 w-full rounded-md border bg-card px-2.5 text-[13px] outline-none transition-shadow placeholder:text-muted-foreground/70 focus:ring-2 focus:ring-ring'

function KeyRow({ id }: { id: ProviderId }) {
  const p = PROVIDERS.find((x) => x.id === id)!
  const s = settings.value!
  const has = s.keys[id]
  const [val, setVal] = useState('')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const submit = async () => {
    if (!val.trim()) return
    setBusy(true)
    const ok = await saveKey(id, val)
    setBusy(false)
    if (ok) {
      setVal('')
      setSaved(true)
      setTimeout(() => setSaved(false), 1600)
    }
  }
  return (
    <div class="flex items-center gap-3 py-2">
      <div class="w-32 shrink-0">
        <div class="font-medium">{p.label}</div>
        <div class={cn('text-xs transition-colors', has ? 'text-success' : 'text-muted-foreground')}>{has ? `Connected · ${s.models.filter((m) => m.provider === id).length} models` : 'Not connected'}</div>
      </div>
      <input
        class={field}
        type="password"
        autocomplete="off"
        spellcheck={false}
        placeholder={has ? '•••••••• (enter a new key to replace)' : `API key (${p.hint})`}
        value={val}
        onInput={(e) => setVal((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => e.key === 'Enter' && submit()}
      />
      <Button size="sm" variant="outline" disabled={!val.trim() || busy} onClick={submit} class="w-24">
        {saved ? <Check size={13} class="pop text-success" /> : busy ? 'Checking…' : has ? 'Replace' : 'Connect'}
      </Button>
      <Button size="icon" variant="ghost" disabled={!has} onClick={() => clearKey(id)} aria-label={`Disconnect ${p.label}`}>
        <Trash2 size={14} />
      </Button>
    </div>
  )
}

function AddModel() {
  const s = settings.value!
  const connected = PROVIDERS.filter((p) => !p.needsKey || s.keys[p.id])
  const [picked, setProvider] = useState<ProviderId | null>(null)
  const provider = connected.find((p) => p.id === picked)?.id ?? connected[0]?.id ?? 'ollama'
  const [id, setId] = useState('')
  const add = () => {
    if (!id.trim()) return
    updateSettings({ models: [...s.models, { provider, id: id.trim() }] })
    setId('')
  }
  return (
    <div class="flex gap-2">
      <select class={cn(field, 'w-40')} value={provider} onChange={(e) => setProvider((e.target as HTMLSelectElement).value as ProviderId)}>
        {connected.map((p) => (
          <option value={p.id}>{p.label}</option>
        ))}
      </select>
      <input class={field} placeholder="Model id, exactly as the provider names it" value={id} onInput={(e) => setId((e.target as HTMLInputElement).value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
      <Button size="sm" variant="outline" onClick={add} disabled={!id.trim()}>
        <Plus size={13} /> Add
      </Button>
    </div>
  )
}

function Section({ title, note, children }: { title: string; note?: string; children: any }) {
  return (
    <section class="mb-6 last:mb-0">
      <h3 class="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{title}</h3>
      {note && <p class="mt-1 text-xs text-muted-foreground">{note}</p>}
      <div class="mt-2">{children}</div>
    </section>
  )
}

function OllamaRow() {
  const s = settings.value!
  const [url, setUrl] = useState(s.ollamaUrl)
  const [busy, setBusy] = useState(false)
  const n = s.models.filter((m) => m.provider === 'ollama').length
  return (
    <div class="flex items-center gap-3 py-2">
      <div class="w-32 shrink-0">
        <div class="font-medium">Ollama (local)</div>
        <div class={cn('text-xs transition-colors', n ? 'text-success' : 'text-muted-foreground')}>{n ? `Connected · ${n} models` : 'Not connected'}</div>
      </div>
      <input class={field} value={url} spellcheck={false} onInput={(e) => setUrl((e.target as HTMLInputElement).value)} onKeyDown={(e) => e.key === 'Enter' && (setBusy(true), connectOllama(url).finally(() => setBusy(false)))} />
      <Button size="sm" variant="outline" class="w-24" disabled={!url.trim() || busy} onClick={() => (setBusy(true), connectOllama(url).finally(() => setBusy(false)))}>
        {busy ? 'Checking…' : n ? 'Refresh' : 'Connect'}
      </Button>
    </div>
  )
}

function ContextRow() {
  const s = settings.value!
  const model = s.activeModel
  const [v, setV] = useState('')
  useEffect(() => setV(s.contextLimits[model] ? String(s.contextLimits[model]) : ''), [model])
  const save = () => void invoke('settings:setContextLimit', model, Number(v.replace(/[^\d]/g, '')) || 0).then((r) => (settings.value = r))
  return (
    <div class="flex items-center gap-3 py-2">
      <div class="w-32 shrink-0 truncate font-medium" title={model}>{model.split(':').slice(1).join(':') || 'No model'}</div>
      <input class={field} placeholder="Automatic (blank)" inputMode="numeric" value={v} disabled={!model} onInput={(e) => setV((e.target as HTMLInputElement).value)} onBlur={save} onKeyDown={(e) => e.key === 'Enter' && save()} />
      <span class="w-24 shrink-0 text-xs text-muted-foreground">tokens</span>
    </div>
  )
}

function Connectors() {
  const [list, setList] = useState<McpServerInfo[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [name, setName] = useState('')
  const [target, setTarget] = useState('')
  const [secrets, setSecrets] = useState('')
  const run = async (p: Promise<McpServerInfo[]>) => {
    setBusy(true)
    setErr('')
    try {
      setList(await p)
      return true
    } catch (e) {
      setErr(String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
      return false
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => void run(invoke('mcp:list')), [])
  const add = async () => {
    // One NAME=value per line: environment variables for a command, headers (Name: value or Name=value) for a URL.
    const pairs = secrets.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const i = l.search(/[=:]/)
      return { name: i < 0 ? l : l.slice(0, i).trim(), value: i < 0 ? '' : l.slice(i + 1).trim() }
    })
    if (await run(invoke('mcp:add', name.trim(), { target, secrets: pairs }))) (setName(''), setTarget(''), setSecrets(''))
  }
  return (
    <>
      {list === null && busy && <div class="py-2 text-xs text-muted-foreground">Connecting…</div>}
      {list?.length === 0 && <div class="py-2 text-xs text-muted-foreground">No connectors yet.</div>}
      <div class="divide-y">
        {list?.map((m) => (
          <div key={m.name} class="flex items-start gap-3 py-2">
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2 font-medium">
                {m.name}
                <span class={cn('text-xs font-normal', m.ok ? 'text-success' : 'text-danger')}>{m.ok ? `Connected · ${m.tools.length} tools` : 'Failed'}</span>
              </div>
              <div class="truncate font-mono text-xs text-muted-foreground" title={m.target}>{m.target}</div>
              {m.secretNames.length > 0 && <div class="text-xs text-muted-foreground">Set: {m.secretNames.join(', ')} (values hidden)</div>}
              {m.error && <div class="mt-0.5 text-xs text-danger">{m.error}</div>}
            </div>
            <Button size="icon" variant="ghost" disabled={busy} onClick={() => void run(invoke('mcp:remove', m.name))} aria-label={`Remove ${m.name}`}>
              <Trash2 size={14} />
            </Button>
          </div>
        ))}
      </div>
      <div class="mt-3 grid gap-2">
        <div class="flex gap-2">
          <input class={cn(field, 'w-40')} placeholder="Name" value={name} spellcheck={false} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
          <input class={field} placeholder="Command (npx -y some-mcp-server) or https:// URL" value={target} spellcheck={false} onInput={(e) => setTarget((e.target as HTMLInputElement).value)} />
        </div>
        <textarea
          class={cn(field, 'h-14 resize-none py-1.5 font-mono')}
          placeholder={'Optional secrets, one per line: API_KEY=… (environment variable, or header for a URL)'}
          spellcheck={false}
          value={secrets}
          onInput={(e) => setSecrets((e.target as HTMLTextAreaElement).value)}
        />
        <div class="flex items-center gap-2">
          <Button size="sm" variant="outline" disabled={busy || !name.trim() || !target.trim()} onClick={add}>
            <Plus size={13} /> {busy ? 'Connecting…' : 'Add connector'}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(invoke('mcp:reload'))}>
            <RefreshCw size={13} /> Reconnect all
          </Button>
          {err && <span class="min-w-0 truncate text-xs text-danger" title={err}>{err}</span>}
        </div>
      </div>
    </>
  )
}

export function SettingsDialog() {
  const s = settings.value
  if (!s) return null
  return (
    <Modal open={settingsOpen.value} onOpenChange={(o) => (settingsOpen.value = o)} title="Settings" description="Connect a provider to get models. Nothing is available until you do.">
      <Section title="Providers">
        <div class={cn('mb-2 flex items-center gap-2 rounded-md px-2.5 py-2 text-xs', s.encryptionAvailable ? 'bg-success/10 text-success' : 'bg-danger/10 text-danger')}>
          {s.encryptionAvailable ? <ShieldCheck size={14} /> : <KeyRound size={14} />}
          {s.encryptionAvailable ? 'Keys are encrypted with the macOS Keychain and never shown again or sent to the interface.' : 'Secure storage is unavailable, so keys cannot be saved.'}
        </div>
        <div class="divide-y">
          {PROVIDERS.filter((p) => p.needsKey).map((p) => (
            <KeyRow key={p.id} id={p.id} />
          ))}
          <OllamaRow />
        </div>
      </Section>
      <Section title="Connectors" note="MCP servers give the agent more tools. Their tools ask for your approval before they run, unless you are in Auto mode. Secrets are stored in a private file on this Mac and never shown again.">
        <Connectors />
      </Section>
      <Section title="Context window" note="Older messages are summarized once the conversation reaches about three quarters of this. Leave blank to use the usual size for the model (minimum 16,000).">
        <ContextRow />
      </Section>
      <Section title="Add a model by hand" note="Connecting a provider loads its models. Use this only for a model the provider did not list.">
        <AddModel />
      </Section>
    </Modal>
  )
}
