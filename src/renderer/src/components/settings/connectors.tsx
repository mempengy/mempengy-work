import { AlertCircle, ChevronDown, ExternalLink, LogOut, Plug, Plus, RefreshCw, X } from 'lucide-preact'
import { useEffect, useState } from 'preact/hooks'
import { type McpServerInfo } from '../../../../shared/ipc'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { api } from '@/api'
import { Card, ConfirmRemove, Label, errText, field } from './shared'
import { Plugins } from './plugins'
import { Advanced, tokens } from './advanced'

export const AUTH_MODES: { id: AuthMode; label: string; hint: string }[] = [
  { id: 'none', label: 'None', hint: 'The server is open, or you will add headers yourself.' },
  { id: 'oauth', label: 'OAuth', hint: 'Sign in with your account in the browser. Most hosted servers use this.' },
  { id: 'bearer', label: 'Token', hint: 'A personal access token or API key, sent as a bearer token.' },
  { id: 'client_credentials', label: 'Client ID & secret', hint: 'For service accounts: no browser, the app signs in as itself.' },
  { id: 'headers', label: 'Custom headers', hint: 'Any other header the server expects, such as X-API-Key.' }
]

export const AUTH_LABEL: Record<string, string> = { none: '', header: 'Token or headers', oauth: 'OAuth', client_credentials: 'Client credentials' }

export type AuthMode = 'none' | 'oauth' | 'bearer' | 'client_credentials' | 'headers'

export function Connectors() {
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
  useEffect(() => void run(api.mcp.list()), [])
  const isUrl = /^https?:\/\//.test(target.trim())
  const modes = isUrl ? AUTH_MODES : []
  const reset = () => (setName(''), setTarget(''), setMode('none'), setRows([{ name: '', value: '' }]), setToken(''), setCid(''), setSecret(''), setScope(''), setIssuer(''))
  const needsFields = isUrl && ((mode === 'bearer' && !token.trim()) || (mode === 'client_credentials' && (!cid.trim() || !secret.trim())))

  const signIn = async (n: string) => {
    setSigning(n)
    setErr('')
    try {
      setList(await api.mcp.signin(n))
    } catch (e) {
      const m = errText(e)
      if (!/cancelled/i.test(m)) setErr(m)
      setList(await api.mcp.list().catch(() => list))
    } finally {
      setSigning(null)
    }
  }
  const add = async () => {
    const secrets = (mode === 'headers' || !isUrl ? rows : []).filter((r) => r.name.trim())
    const auth = !isUrl ? undefined : mode === 'bearer' ? { type: 'bearer' as const, token } : mode === 'oauth' ? { type: 'oauth' as const, clientId: cid, clientSecret: secret, scope } : mode === 'client_credentials' ? { type: 'client_credentials' as const, clientId: cid, clientSecret: secret, scope, issuer } : undefined
    const n = name.trim()
    if (await run(api.mcp.add(n, { target, secrets, auth }))) {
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
                  <Button size="sm" variant="outline" onClick={() => void api.mcp.cancelsignin(m.name)}>
                    Cancel
                  </Button>
                ) : m.needsSignIn || (m.auth === 'oauth' && !m.ok) ? (
                  <Button size="sm" disabled={busy || signing !== null} onClick={() => void signIn(m.name)}>
                    <ExternalLink size={13} /> Sign in
                  </Button>
                ) : m.auth === 'oauth' && m.signedIn ? (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(api.mcp.signout(m.name))}>
                    <LogOut size={13} /> Sign out
                  </Button>
                ) : null}
                {m.plugin ? <span class="rounded-sm bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground" title="Manage it in Plugins">Plugin: {m.plugin}</span> : <ConfirmRemove label={`Remove ${m.name}`} disabled={busy || waiting} onConfirm={() => void run(api.mcp.remove(m.name))} />}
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
                        <code class="rounded-sm bg-muted px-1.5 py-0.5 text-[11px]">{t}</code>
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
                    <p class="text-muted-foreground">Only needed if the server does not register apps automatically. Register Pengy there with the redirect address <code class="rounded-sm bg-muted px-1">http://127.0.0.1:47617/callback</code>.</p>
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
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(api.mcp.reload())}>
            <RefreshCw size={13} class={cn(busy && 'animate-spin')} /> Reconnect all
          </Button>
        </div>
      )}
    </div>
  )
}
