import { AlertCircle, Check, ChevronDown, ExternalLink, Puzzle, RotateCw, Search, Store } from 'lucide-preact'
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

export const OFFICIAL = 'anthropics/claude-plugins-official'

export const Mark = ({ name }: { name: string }) => (
  <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted text-[13px] font-semibold uppercase text-muted-foreground">{name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2)}</div>
)

export function PluginRow({ p, onOpen }: { p: CatalogPlugin; onOpen: () => void }) {
  return (
    <button class={cn('flex w-full items-start gap-3 rounded-lg border bg-card px-3.5 py-3 text-left transition-colors hover:bg-accent/50', p.unsupported && 'opacity-60')} onClick={onOpen}>
      <Mark name={p.displayName ?? p.name} />
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-2">
          <span class="truncate text-[13px] font-medium">{p.displayName ?? p.name}</span>
          {p.category && <Badge>{p.category}</Badge>}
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

export function Plugins({ tab, onTabChange }: { tab: 'discover' | 'installed'; onTabChange: (tab: 'discover' | 'installed') => void }) {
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
          <Button size="sm" variant="outline" onClick={() => setMkts(true)}>Add a marketplace</Button>
        </div>
        {!mkts && errBox}
        {marketplaceDialog}
        {st.installed.length > 0 && <p class="text-xs text-muted-foreground">You have {st.installed.length} installed plugin{st.installed.length === 1 ? '' : 's'}; their marketplace was removed.</p>}
      </div>
    )

  const toggle = (k: string, on: boolean) => void call('toggle', api.plugins.toggle(k, on))
  return (
    <div class="grid gap-3.5">
      <div class="flex items-center justify-end">
        <Button size="sm" variant="ghost" onClick={() => setMkts(true)}>
          <Store size={13} /> Marketplaces · {st.marketplaces.length}
        </Button>
      </div>

      {marketplaceDialog}
      {!mkts && errBox}

      {tab === 'discover' ? (
        <>
          <div class="relative">
            <Search size={14} class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input class='pl-9' placeholder={`Search ${st.catalog.length} plugins`} aria-label="Search plugins" value={q} onInput={(e) => (setQ((e.target as HTMLInputElement).value), setLimit(30))} />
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
                <ConfirmRemove label={`Uninstall ${i.name}`} disabled={busy !== null} onConfirm={() => void call('rm', api.plugins.uninstall(i.key))} />
              </div>
            )
          })}
          <p class="px-1 text-xs text-muted-foreground">A plugin that is off keeps its files but gives Mempengy no skills or connectors. Changes apply from your next message.</p>
        </div>
      )}
    </div>
  )
}
