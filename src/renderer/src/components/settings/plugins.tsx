import { AlertCircle, Check, ChevronDown, ChevronRight, ExternalLink, Puzzle, RotateCw, Search, Store } from 'lucide-preact'
import { useEffect, useMemo, useState } from 'preact/hooks'
import { type CatalogPlugin, type InstalledPlugin, type PluginPreview, type PluginsState } from '../../../../shared/ipc'
import { ago } from '@/state'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { Badge } from '../ui/badge'
import { Alert } from '../ui/alert'
import { api } from '@/api'
import { Input } from '../ui/input'
import { Checkbox } from '../ui/checkbox'
import { Switch } from '../ui/switch'
import { ConfirmRemove, errText } from './shared'
import { Connectors } from './connectors'
import { Skills } from './skills'
import { Modal } from '../ui/dialog'
import { personaName } from '../../state'

export const OFFICIAL = 'anthropics/claude-plugins-official'

const MARK_TONES = [
  'bg-amber-500/15 text-amber-800 dark:bg-amber-400/15 dark:text-amber-200',
  'bg-sky-500/15 text-sky-800 dark:bg-sky-400/15 dark:text-sky-200',
  'bg-emerald-500/15 text-emerald-800 dark:bg-emerald-400/15 dark:text-emerald-200',
  'bg-violet-500/15 text-violet-800 dark:bg-violet-400/15 dark:text-violet-200',
  'bg-rose-500/15 text-rose-800 dark:bg-rose-400/15 dark:text-rose-200',
  'bg-cyan-500/15 text-cyan-800 dark:bg-cyan-400/15 dark:text-cyan-200',
  'bg-orange-500/15 text-orange-800 dark:bg-orange-400/15 dark:text-orange-200',
  'bg-slate-500/15 text-slate-700 dark:bg-slate-400/15 dark:text-slate-200'
]

function markTone(name: string) {
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0
  return MARK_TONES[h % MARK_TONES.length]
}

const UPPER_WORDS = new Set(['pr', 'api', 'mcp', 'sql', 'cli', 'ci', 'cd', 'ai', 'ui', 'ux', 'sdk'])

export function formatPluginTitle(name: string, displayName?: string) {
  if (displayName) return displayName
  return name
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => (UPPER_WORDS.has(w.toLowerCase()) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
    .join(' ')
}

function formatCategory(c: string) {
  return c ? c[0].toUpperCase() + c.slice(1) : c
}

export const Mark = ({ name }: { name: string }) => (
  <div class={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[13px] font-semibold uppercase', markTone(name))}>
    {name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2)}
  </div>
)

export function PluginRow({ p, onOpen }: { p: CatalogPlugin; onOpen: () => void }) {
  const title = formatPluginTitle(p.name, p.displayName)
  const unavailable = !!p.unsupported && !p.installed
  const body = (
    <>
      <Mark name={title} />
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="truncate text-[13px] font-medium">{title}</span>
          {p.category && <Badge>{formatCategory(p.category)}</Badge>}
        </div>
        <div class="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{p.description || 'No description.'}</div>
        {unavailable && <div class="mt-1 text-[11px] text-muted-foreground/90">{p.unsupported}</div>}
        <div class="mt-1 text-[11px] text-muted-foreground/80">{[p.author, p.version && `v${p.version}`].filter(Boolean).join(' · ')}</div>
      </div>
      <div class="shrink-0 self-center text-xs">
        {p.updateAvailable ? (
          <span class="rounded-md bg-primary px-2 py-1 font-medium text-primary-foreground">Update</span>
        ) : p.installed ? (
          <span class="flex items-center gap-1 font-medium text-success">
            <Check size={13} /> Installed
          </span>
        ) : unavailable ? (
          <Badge title={p.unsupported}>Unavailable</Badge>
        ) : (
          <ChevronRight size={15} class="text-muted-foreground/40 transition-all group-hover:translate-x-0.5 group-hover:text-muted-foreground" />
        )}
      </div>
    </>
  )
  if (unavailable) {
    return (
      <div role="group" aria-label={title} class="flex h-full w-full items-start gap-3 rounded-lg border bg-card/60 px-3.5 py-3 text-left opacity-65">
        {body}
      </div>
    )
  }
  return (
    <button class="group flex h-full w-full items-start gap-3 rounded-lg border bg-card px-3.5 py-3 text-left transition-colors hover:border-primary/35 hover:bg-accent/40" onClick={onOpen}>
      {body}
    </button>
  )
}

export function PluginDetail({ p, onBack, onDone }: { p: CatalogPlugin | InstalledPlugin; onBack: () => void; onDone: (s: PluginsState) => void }) {
  const [pv, setPv] = useState<PluginPreview | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [agree, setAgree] = useState(false)
  useEffect(() => {
    let dead = false
    api.plugins.inspect(p.key).then((r) => !dead && setPv(r), (e) => !dead && setErr(errText(e)))
    return () => {
      dead = true
      void api.plugins.discard(p.key)
    }
  }, [p.key])
  const programs = pv?.connectors.filter((c) => c.kind === 'command') ?? []
  const nothing = !!pv && !pv.skills.length && !pv.connectors.length
  const install = async () => {
    if (!pv) return
    setBusy(true)
    setErr('')
    try {
      onDone(await api.plugins.install(p.key, pv.fingerprint))
    } catch (e) {
      setErr(errText(e))
      setBusy(false)
    }
  }
  const updating = !!pv?.installedVersion
  const title = formatPluginTitle(p.name, (p as CatalogPlugin).displayName)
  return (
    <div class="grid gap-4">
      <button class="flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground" onClick={onBack}>
        <ChevronDown size={13} class="rotate-90" /> All plugins
      </button>
      <div class="flex items-start gap-3">
        <Mark name={title} />
        <div class="min-w-0 flex-1">
          <h3 class="text-[15px] font-semibold">{title}</h3>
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
        <Alert>{err}</Alert>
      )}

      {pv && (
        <>
          <div class="grid gap-4 rounded-lg border bg-card p-3.5">
            <section>
              <h4 class="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Skills · {pv.skills.length}</h4>
              {pv.skills.length === 0 ? (
                <div class="text-xs text-muted-foreground">None.</div>
              ) : (
                <ul class="grid gap-2">
                  {pv.skills.map((k) => (
                    <li key={k.name} class="flex flex-col gap-0.5 text-xs">
                      <span class="font-medium">{k.name}</span>
                      {k.description && <span class="text-muted-foreground">{k.description}</span>}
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
                      <code class="mt-0.5 block select-text break-all rounded-sm bg-muted px-1.5 py-1 font-mono text-[11px]">{c.target}</code>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {pv.unsupported.length > 0 && (
              <section>
                <h4 class="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Not used by Mempengy yet</h4>
                <div class="flex flex-wrap gap-1">
                  {pv.unsupported.map((u) => (
                    <Badge key={u}>{u}</Badge>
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
              <Checkbox class="mt-0.5" checked={agree} onChange={(e) => setAgree((e.target as HTMLInputElement).checked)} />
              <span>
                This plugin starts {programs.length === 1 ? 'a program' : `${programs.length} programs`} on your Mac when it is on, with your permissions. Only install plugins from people you trust. Tools it adds still ask before they run.
              </span>
            </label>
          )}
          <div class="flex items-center justify-end gap-2">
            <Button disabled={busy || nothing || (programs.length > 0 && !agree)} onClick={install}>
              {busy ? 'Installing…' : updating ? `Update to v${pv.version ?? 'latest'}` : 'Install'}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

export function Plugins({ tab, description, onTabChange }: { tab: 'discover' | 'installed'; description?: string; onTabChange: (tab: 'discover' | 'installed') => void }) {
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
  useEffect(() => void call('load', api.plugins.state()), [])
  const addMkt = async (value: string) => {
    if (await call('add', api.plugins.addMarketplace(value))) (setInput(''), setMkts(false))
  }
  const catalog = st?.catalog ?? []
  const cats = useMemo(() => [...new Set(catalog.map((c) => c.category).filter(Boolean))] as string[], [catalog])
  const needle = q.trim().toLowerCase()
  const hits = useMemo(
    () =>
      catalog.filter(
        (c) =>
          (!cat || c.category === cat) &&
          (!needle || `${c.name} ${c.displayName ?? ''} ${c.description} ${c.author ?? ''} ${(c.tags ?? []).join(' ')}`.toLowerCase().includes(needle))
      ),
    [catalog, cat, needle]
  )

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
    <Alert>{err}</Alert>
  )
  const addForm = (
    <div class="flex gap-2">
      <Input placeholder="owner/repository, or an https address ending in .json" spellcheck={false} aria-label="Marketplace" value={input} onInput={(e) => setInput((e.target as HTMLInputElement).value)} onKeyDown={(e) => e.key === 'Enter' && input.trim() && addMkt(input)} />
      <Button class="h-9" disabled={!input.trim() || busy !== null} onClick={() => addMkt(input)}>
        {busy === 'add' ? 'Adding…' : 'Add'}
      </Button>
    </div>
  )
  const marketplaceDialog = (
    <Modal open={mkts} onOpenChange={setMkts} title="Marketplaces" description="Add or manage plugin catalogs.">
      <div class="grid gap-3">
        {err && <Alert>{err}</Alert>}
        <div class="grid gap-2">
          {st.marketplaces.map((m) => (
            <div key={m.name} class="flex items-center gap-3 rounded-lg border bg-card p-3">
              <div class="min-w-0 flex-1">
                <div class="truncate text-[13px] font-medium">{m.name}</div>
                <div class="truncate text-xs text-muted-foreground">{m.source} · {m.pluginCount} plugins · updated {ago(m.updatedAt)}</div>
              </div>
              <Button size="icon" variant="ghost" disabled={busy !== null} aria-label={`Refresh ${m.name}`} title="Check for new plugins and versions" onClick={() => void call('refresh', api.plugins.refreshMarketplace(m.name))}>
                <RotateCw size={14} class={cn(busy === 'refresh' && 'animate-spin')} />
              </Button>
              <ConfirmRemove label={`Remove ${m.name}`} disabled={busy !== null} onConfirm={() => void call('rm', api.plugins.removeMarketplace(m.name))} />
            </div>
          ))}
        </div>
        <div class="grid gap-2 border-t pt-3">
          <div class="text-xs font-medium">Add a marketplace</div>
          {addForm}
        </div>
      </div>
    </Modal>
  )

  if (tab === 'discover' && !st.marketplaces.length)
    return (
      <div class="grid gap-4">
        {description && <p class="text-[13px] text-muted-foreground">{description}</p>}
        <div class="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center">
          <Store size={22} class="text-muted-foreground" />
          <div>
            <div class="text-[13px] font-medium">Add a marketplace to browse plugins</div>
            <div class="mx-auto mt-0.5 max-w-sm text-xs text-muted-foreground">A marketplace is a catalog of plugins kept on GitHub. Each plugin can bring skills and connectors; you see what is inside before anything is installed.</div>
          </div>
          <div class="flex flex-wrap items-center justify-center gap-2">
            <Button disabled={busy !== null} onClick={() => addMkt(OFFICIAL)}>
              {busy === 'add' ? 'Fetching the catalog…' : "Add Anthropic's marketplace"}
            </Button>
            <Button variant="outline" disabled={busy !== null} onClick={() => setMkts(true)}>
              Add your own
            </Button>
          </div>
        </div>
        {!mkts && errBox}
        {marketplaceDialog}
        {st.installed.length > 0 && <p class="text-xs text-muted-foreground">You have {st.installed.length} installed plugin{st.installed.length === 1 ? '' : 's'}; their marketplace was removed.</p>}
      </div>
    )

  const toggle = (k: string, on: boolean) => void call('toggle', api.plugins.toggle(k, on))
  return (
    <div class="grid gap-3.5">
      {description && <p class="text-[13px] text-muted-foreground">{description}</p>}

      {marketplaceDialog}
      {!mkts && errBox}

      {tab === 'discover' ? (
        <>
          <div class="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div class="relative flex-1">
              <Search size={14} class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input class='pl-9' placeholder={`Search ${st.catalog.length} plugins`} aria-label="Search plugins" value={q} onInput={(e) => (setQ((e.target as HTMLInputElement).value), setLimit(30))} />
            </div>
            <Button variant="outline" class="h-9 shrink-0" onClick={() => setMkts(true)}>
              <Store size={14} /> Marketplaces · {st.marketplaces.length}
            </Button>
          </div>
          {cats.length > 1 && (
            <div class="flex flex-wrap gap-1.5">
              {['', ...cats].map((c) => (
                <button key={c} aria-pressed={cat === c} class={cn('h-6 rounded-full border px-2.5 text-[11px] transition-colors', cat === c ? 'border-primary bg-primary/10 font-medium text-primary' : 'hover:bg-accent')} onClick={() => (setCat(c), setLimit(30))}>
                  {c ? formatCategory(c) : 'All'}
                </button>
              ))}
            </div>
          )}
          <div class="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {hits.slice(0, limit).map((c) => (
              <PluginRow key={c.key} p={c} onOpen={() => setDetail(c)} />
            ))}
          </div>
          {hits.length === 0 && <div class="py-8 text-center text-xs text-muted-foreground">Nothing matches “{q}”.</div>}
          {hits.length > limit && (
            <Button variant="outline" class="mx-auto" onClick={() => setLimit(limit + 30)}>
              Show more ({hits.length - limit})
            </Button>
          )}
        </>
      ) : st.installed.length === 0 ? (
        <div class="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center">
          <Puzzle size={22} class="text-muted-foreground" />
          <div>
            <div class="text-[13px] font-medium">No plugins installed</div>
            <div class="mx-auto mt-0.5 max-w-sm text-xs text-muted-foreground">Plugins bundle reusable skills and connectors you can turn on or off together.</div>
          </div>
          <Button size="sm" variant="outline" onClick={() => onTabChange('discover')}>
            Browse plugins
          </Button>
        </div>
      ) : (
        <div class="grid gap-2">
          {st.installed.map((i) => {
            const upd = st.catalog.find((c) => c.key === i.key)?.updateAvailable
            const title = formatPluginTitle(i.name, i.displayName)
            return (
              <div key={i.key} class="flex items-center gap-3 rounded-lg border bg-card px-3.5 py-3">
                <Mark name={title} />
                <button class="min-w-0 flex-1 text-left" onClick={() => setDetail(i)}>
                  <div class={cn('truncate text-[13px] font-medium', !i.enabled && 'text-muted-foreground')}>{title}</div>
                  <div class="truncate text-xs text-muted-foreground">{[i.version && `v${i.version}`, `${i.skills} skill${i.skills === 1 ? '' : 's'}`, `${i.connectors} connector${i.connectors === 1 ? '' : 's'}`, i.marketplace].filter(Boolean).join(' · ')}</div>
                </button>
                {upd && (
                  <Button size="sm" onClick={() => setDetail(i)}>
                    Update
                  </Button>
                )}
                <Switch on={i.enabled} onChange={(v) => toggle(i.key, v)} label={`Use ${i.name}`} disabled={busy !== null} />
                <ConfirmRemove label={`Uninstall ${i.name}`} disabled={busy !== null} onConfirm={() => void call('rm', api.plugins.uninstall(i.key))} />
              </div>
            )
          })}
          <p class="px-1 text-xs text-muted-foreground">A plugin that is off keeps its files but gives {personaName()} no skills or connectors. Changes apply from your next message.</p>
        </div>
      )}
    </div>
  )
}
