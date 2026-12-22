import { AlertCircle, Check, ChevronDown, ChevronRight, ExternalLink, Puzzle, RotateCw, Search, Store } from 'lucide-preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { type CatalogPlugin, type InstalledPlugin, type PluginPreview, type PluginsState } from '../../../../shared/ipc';
import { ago, personaName } from '@/state';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Alert } from '../ui/alert';
import { api } from '@/api';
import { Input } from '../ui/input';
import { Checkbox } from '../ui/checkbox';
import { Switch } from '../ui/switch';
import { ConfirmRemove, errText } from './shared';
import { Modal } from '../ui/dialog';
import { copy } from '../../../../themes/active';

export const OFFICIAL = 'anthropics/claude-plugins-official';

const MARK_TONES = [
  'bg-tag-1/15 text-tag-1-foreground',
  'bg-tag-2/15 text-tag-2-foreground',
  'bg-tag-3/15 text-tag-3-foreground',
  'bg-tag-4/15 text-tag-4-foreground',
  'bg-tag-5/15 text-tag-5-foreground',
  'bg-tag-6/15 text-tag-6-foreground',
  'bg-tag-7/15 text-tag-7-foreground',
  'bg-tag-8/15 text-tag-8-foreground'
];

function markTone(name: string) {
  let h = 0;
  for (let i = 0; i < name.length; i++) {
    h = (h * 31 + name.charCodeAt(i)) >>> 0;
  }

  return MARK_TONES[h % MARK_TONES.length];
}

const UPPER_WORDS = new Set(['pr', 'api', 'mcp', 'sql', 'cli', 'ci', 'cd', 'ai', 'ui', 'ux', 'sdk']);

export function formatPluginTitle(name: string, displayName?: string) {
  if (displayName) {
    return displayName;
  }

  return name
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => (UPPER_WORDS.has(w.toLowerCase()) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
    .join(' ');
}

function formatCategory(c: string) {
  return c ? c[0].toUpperCase() + c.slice(1) : c;
}

export const Mark = ({ name }: { name: string }) => (
  <div class={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[13px] font-semibold uppercase', markTone(name))}>
    {name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2)}
  </div>
);

export function PluginRow({ p, onOpen }: { p: CatalogPlugin; onOpen: () => void }) {
  const title = formatPluginTitle(p.name, p.displayName);
  const unavailable = !!p.unsupported && !p.installed;
  const body = (
    <>
      <Mark name={title} />
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="truncate text-[13px] font-medium">{title}</span>
          {p.category && <Badge>{formatCategory(p.category)}</Badge>}
        </div>
        <div class="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{p.description || copy.settings.plugins.noDescription}</div>
        {unavailable && <div class="mt-1 text-[11px] text-muted-foreground/90">{p.unsupported}</div>}
        <div class="mt-1 text-[11px] text-muted-foreground/80">{[p.author, p.version && copy.common.version(p.version)].filter(Boolean).join(' · ')}</div>
      </div>
      <div class="shrink-0 self-center text-xs">
        {p.updateAvailable ? (
          <span class="rounded-md bg-primary px-2 py-1 font-medium text-primary-foreground">{copy.common.update}</span>
        ) : p.installed ? (
          <span class="flex items-center gap-1 font-medium text-success">
            <Check size={13} />
            {copy.settings.plugins.isInstalled}
          </span>
        ) : unavailable ? (
          <Badge title={p.unsupported}>{copy.settings.plugins.unavailable}</Badge>
        ) : (
          <ChevronRight size={15} class="text-muted-foreground/40 transition-all group-hover:translate-x-0.5 group-hover:text-muted-foreground" />
        )}
      </div>
    </>
  );
  if (unavailable) {
    return (
      <div role="group" aria-label={title} class="flex h-full w-full items-start gap-3 rounded-lg border bg-card/60 px-3.5 py-3 text-left opacity-65">
        {body}
      </div>
    );
  }

  return (
    <button
      class="group flex h-full w-full items-start gap-3 rounded-lg border bg-card px-3.5 py-3 text-left transition-colors hover:border-primary/35 hover:bg-accent/40"
      onClick={onOpen}
    >
      {body}
    </button>
  );
}

export function PluginDetail({ p, onBack, onDone }: { p: CatalogPlugin | InstalledPlugin; onBack: () => void; onDone: (s: PluginsState) => void }) {
  const [pv, setPv] = useState<PluginPreview | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [agree, setAgree] = useState(false);
  useEffect(() => {
    let dead = false;
    api.plugins.inspect(p.key).then(
      (r) => !dead && setPv(r),
      (e) => !dead && setErr(errText(e))
    );

    return () => {
      dead = true;
      void api.plugins.discard(p.key);
    };
  }, [p.key]);
  const programs = pv?.connectors.filter((c) => c.kind === 'command') ?? [];
  const nothing = !!pv && !pv.skills.length && !pv.connectors.length;
  const install = async () => {
    if (!pv) {
      return;
    }

    setBusy(true);
    setErr('');
    try {
      onDone(await api.plugins.install(p.key, pv.fingerprint));
    } catch (e) {
      setErr(errText(e));
      setBusy(false);
    }
  };

  const updating = !!pv?.installedVersion;
  const title = formatPluginTitle(p.name, (p as CatalogPlugin).displayName);

  return (
    <div class="grid gap-4">
      <button class="flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground" onClick={onBack}>
        <ChevronDown size={13} class="rotate-90" />
        {copy.settings.plugins.back}
      </button>
      <div class="flex items-start gap-3">
        <Mark name={title} />
        <div class="min-w-0 flex-1">
          <h3 class="text-[15px] font-semibold">{title}</h3>
          <div class="text-xs text-muted-foreground">
            {[pv?.author ?? p.author, pv?.version && copy.common.version(pv.version), p.marketplace].filter(Boolean).join(' · ')}
          </div>
        </div>
        {pv?.homepage && (
          <a href={pv.homepage} target="_blank" rel="noreferrer" class="flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
            {copy.settings.plugins.website}
            <ExternalLink size={12} />
          </a>
        )}
      </div>
      <p class="text-[13px]">{pv?.description || p.description}</p>

      {!pv && !err && (
        <div class="animate-pulse rounded-lg border border-dashed px-4 py-8 text-center text-xs text-muted-foreground">{copy.settings.plugins.fetching}</div>
      )}
      {err && <Alert>{err}</Alert>}

      {pv && (
        <>
          <div class="grid gap-4 rounded-lg border bg-card p-3.5">
            <section>
              <h4 class="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                {copy.settings.plugins.skillCount(pv.skills.length)}
              </h4>
              {pv.skills.length === 0 ? (
                <div class="text-xs text-muted-foreground">{copy.common.noneDot}</div>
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
              <h4 class="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                {copy.settings.plugins.connectorCount(pv.connectors.length)}
              </h4>
              {pv.connectors.length === 0 ? (
                <div class="text-xs text-muted-foreground">{copy.common.noneDot}</div>
              ) : (
                <ul class="grid gap-1.5">
                  {pv.connectors.map((c) => (
                    <li key={c.name} class="text-xs">
                      <span class="font-medium">{c.name}</span>{' '}
                      <span class="text-muted-foreground">{c.kind === 'command' ? copy.settings.plugins.runsProgram : copy.settings.plugins.remoteServer}</span>
                      <code class="mt-0.5 block select-text break-all rounded-sm bg-muted px-1.5 py-1 font-mono text-[11px]">{c.target}</code>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {pv.unsupported.length > 0 && (
              <section>
                <h4 class="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{copy.settings.plugins.unused}</h4>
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
              <span>{copy.settings.plugins.programsWarning(programs.length)}</span>
            </label>
          )}
          <div class="flex items-center justify-end gap-2">
            <Button disabled={busy || nothing || (programs.length > 0 && !agree)} onClick={install}>
              {busy ? copy.settings.plugins.installing : updating ? copy.settings.plugins.updateTo(pv.version) : copy.settings.plugins.install}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

export function Plugins({
  tab,
  description,
  onTabChange
}: {
  tab: 'discover' | 'installed';
  description?: string;
  onTabChange: (tab: 'discover' | 'installed') => void;
}) {
  const [st, setSt] = useState<PluginsState | null>(null);
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [limit, setLimit] = useState(30);
  const [detail, setDetail] = useState<(CatalogPlugin | InstalledPlugin) | null>(null);
  const [mkts, setMkts] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const call = async (what: string, p: Promise<PluginsState>) => {
    setBusy(what);
    setErr('');
    try {
      setSt(await p);

      return true;
    } catch (e) {
      setErr(errText(e));

      return false;
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => void call('load', api.plugins.state()), []);
  const addMkt = async (value: string) => {
    if (await call('add', api.plugins.addMarketplace(value))) {
      setInput('');
      setMkts(false);
    }
  };

  const catalog = st?.catalog ?? [];
  const cats = useMemo(() => [...new Set(catalog.map((c) => c.category).filter(Boolean))] as string[], [catalog]);
  const needle = q.trim().toLowerCase();
  const hits = useMemo(
    () =>
      catalog.filter(
        (c) =>
          (!cat || c.category === cat) &&
          (!needle || `${c.name} ${c.displayName ?? ''} ${c.description} ${c.author ?? ''} ${(c.tags ?? []).join(' ')}`.toLowerCase().includes(needle))
      ),
    [catalog, cat, needle]
  );

  if (!st) {
    return <div class="py-6 text-center text-xs text-muted-foreground">{err || copy.common.loading}</div>;
  }

  if (detail) {
    return (
      <PluginDetail
        p={detail}
        onBack={() => setDetail(null)}
        onDone={(s) => {
          setSt(s);
          setDetail(null);

          return onTabChange('installed');
        }}
      />
    );
  }

  const errBox = err && <Alert>{err}</Alert>;
  const addForm = (
    <div class="flex gap-2">
      <Input
        placeholder={copy.settings.plugins.market.example}
        spellcheck={false}
        aria-label={copy.settings.plugins.market.label}
        value={input}
        onInput={(e) => setInput((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => e.key === 'Enter' && input.trim() && addMkt(input)}
      />
      <Button class="h-9" disabled={!input.trim() || busy !== null} onClick={() => addMkt(input)}>
        {busy === 'add' ? copy.common.adding : copy.common.add}
      </Button>
    </div>
  );
  const marketplaceDialog = (
    <Modal open={mkts} onOpenChange={setMkts} title={copy.settings.plugins.market.title} description={copy.settings.plugins.market.manage}>
      <div class="grid gap-3">
        {err && <Alert>{err}</Alert>}
        <div class="grid gap-2">
          {st.marketplaces.map((m) => (
            <div key={m.name} class="flex items-center gap-3 rounded-lg border bg-card p-3">
              <div class="min-w-0 flex-1">
                <div class="truncate text-[13px] font-medium">{m.name}</div>
                <div class="truncate text-xs text-muted-foreground">{copy.settings.plugins.market.row(m.source, m.pluginCount, ago(m.updatedAt))}</div>
              </div>
              <Button
                size="icon"
                variant="ghost"
                disabled={busy !== null}
                aria-label={copy.settings.plugins.market.refresh(m.name)}
                title={copy.settings.plugins.market.checkNew}
                onClick={() => void call('refresh', api.plugins.refreshMarketplace(m.name))}
              >
                <RotateCw size={14} class={cn(busy === 'refresh' && 'animate-spin')} />
              </Button>
              <ConfirmRemove
                label={copy.settings.plugins.market.remove(m.name)}
                disabled={busy !== null}
                onConfirm={() => void call('rm', api.plugins.removeMarketplace(m.name))}
              />
            </div>
          ))}
        </div>
        <div class="grid gap-2 border-t pt-3">
          <div class="text-xs font-medium">{copy.settings.plugins.market.add}</div>
          {addForm}
        </div>
      </div>
    </Modal>
  );

  if (tab === 'discover' && !st.marketplaces.length) {
    return (
      <div class="grid gap-4">
        {description && <p class="text-[13px] text-muted-foreground">{description}</p>}
        <div class="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center">
          <Store size={22} class="text-muted-foreground" />
          <div>
            <div class="text-[13px] font-medium">{copy.settings.plugins.market.empty}</div>
            <div class="mx-auto mt-0.5 max-w-sm text-xs text-muted-foreground">{copy.settings.plugins.market.emptyDetail}</div>
          </div>
          <div class="flex flex-wrap items-center justify-center gap-2">
            <Button disabled={busy !== null} onClick={() => addMkt(OFFICIAL)}>
              {busy === 'add' ? copy.settings.plugins.market.fetching : copy.settings.plugins.market.addAnthropic}
            </Button>
            <Button variant="outline" disabled={busy !== null} onClick={() => setMkts(true)}>
              {copy.settings.plugins.market.addOwn}
            </Button>
          </div>
        </div>
        {!mkts && errBox}
        {marketplaceDialog}
        {st.installed.length > 0 && <p class="text-xs text-muted-foreground">{copy.settings.plugins.orphaned(st.installed.length)}</p>}
      </div>
    );
  }

  const toggle = (k: string, on: boolean) => void call('toggle', api.plugins.toggle(k, on));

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
              <Input
                class="pl-9"
                placeholder={copy.settings.plugins.searchCount(st.catalog.length)}
                aria-label={copy.settings.plugins.search}
                value={q}
                onInput={(e) => {
                  setQ((e.target as HTMLInputElement).value);

                  return setLimit(30);
                }}
              />
            </div>
            <Button variant="outline" class="h-9 shrink-0" onClick={() => setMkts(true)}>
              <Store size={14} />
              {copy.settings.plugins.market.count(st.marketplaces.length)}
            </Button>
          </div>
          {cats.length > 1 && (
            <div class="flex flex-wrap gap-1.5">
              {['', ...cats].map((c) => (
                <button
                  key={c}
                  aria-pressed={cat === c}
                  class={cn(
                    'h-6 rounded-full border px-2.5 text-[11px] transition-colors',
                    cat === c ? 'border-primary bg-primary/10 font-medium text-primary' : 'hover:bg-accent'
                  )}
                  onClick={() => {
                    setCat(c);

                    return setLimit(30);
                  }}
                >
                  {c ? formatCategory(c) : copy.common.all}
                </button>
              ))}
            </div>
          )}
          <div class="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {hits.slice(0, limit).map((c) => (
              <PluginRow key={c.key} p={c} onOpen={() => setDetail(c)} />
            ))}
          </div>
          {hits.length === 0 && <div class="py-8 text-center text-xs text-muted-foreground">{copy.common.noMatch(q)}</div>}
          {hits.length > limit && (
            <Button variant="outline" class="mx-auto" onClick={() => setLimit(limit + 30)}>
              {copy.common.showMore(hits.length - limit)}
            </Button>
          )}
        </>
      ) : st.installed.length === 0 ? (
        <div class="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center">
          <Puzzle size={22} class="text-muted-foreground" />
          <div>
            <div class="text-[13px] font-medium">{copy.settings.plugins.noneInstalled}</div>
            <div class="mx-auto mt-0.5 max-w-sm text-xs text-muted-foreground">{copy.settings.plugins.noneInstalledDetail}</div>
          </div>
          <Button size="sm" variant="outline" onClick={() => onTabChange('discover')}>
            {copy.settings.plugins.browse}
          </Button>
        </div>
      ) : (
        <div class="grid gap-2">
          {st.installed.map((i) => {
            const upd = st.catalog.find((c) => c.key === i.key)?.updateAvailable;
            const title = formatPluginTitle(i.name, i.displayName);

            return (
              <div key={i.key} class="flex items-center gap-3 rounded-lg border bg-card px-3.5 py-3">
                <Mark name={title} />
                <button class="min-w-0 flex-1 text-left" onClick={() => setDetail(i)}>
                  <div class={cn('truncate text-[13px] font-medium', !i.enabled && 'text-muted-foreground')}>{title}</div>
                  <div class="truncate text-xs text-muted-foreground">
                    {[
                      i.version && copy.common.version(i.version),
                      copy.settings.plugins.skillTotal(i.skills),
                      copy.settings.plugins.connectorTotal(i.connectors),
                      i.marketplace
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </button>
                {upd && (
                  <Button size="sm" onClick={() => setDetail(i)}>
                    {copy.common.update}
                  </Button>
                )}
                <Switch on={i.enabled} onChange={(v) => toggle(i.key, v)} label={copy.settings.plugins.use(i.name)} disabled={busy !== null} />
                <ConfirmRemove
                  label={copy.settings.plugins.uninstall(i.name)}
                  disabled={busy !== null}
                  onConfirm={() => void call('rm', api.plugins.uninstall(i.key))}
                />
              </div>
            );
          })}
          <p class="px-1 text-xs text-muted-foreground">{copy.settings.plugins.offNote(personaName())}</p>
        </div>
      )}
    </div>
  );
}
