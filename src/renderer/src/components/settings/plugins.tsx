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
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }

  return MARK_TONES[hash % MARK_TONES.length];
}

const UPPER_WORDS = new Set(['pr', 'api', 'mcp', 'sql', 'cli', 'ci', 'cd', 'ai', 'ui', 'ux', 'sdk']);

export function formatPluginTitle(name: string, displayName?: string) {
  if (displayName) {
    return displayName;
  }

  return name
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => (UPPER_WORDS.has(word.toLowerCase()) ? word.toUpperCase() : word[0].toUpperCase() + word.slice(1)))
    .join(' ');
}

function formatCategory(category: string) {
  return category ? category[0].toUpperCase() + category.slice(1) : category;
}

export const Mark = ({ name }: { name: string }) => (
  <div class={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[13px] font-semibold uppercase', markTone(name))}>
    {name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2)}
  </div>
);

/** What the right end of a plugin's row says about it. */
function rowStatus(plugin: CatalogPlugin, isUnavailable: boolean) {
  if (plugin.updateAvailable) {
    return <span class="rounded-md bg-primary px-2 py-1 font-medium text-primary-foreground">{copy.common.update}</span>;
  }

  if (plugin.installed) {
    return (
      <span class="flex items-center gap-1 font-medium text-success">
        <Check size={13} />
        {copy.settings.plugins.isInstalled}
      </span>
    );
  }

  return isUnavailable ? (
    <Badge title={plugin.unsupported}>{copy.settings.plugins.unavailable}</Badge>
  ) : (
    <ChevronRight size={15} class="text-muted-foreground/40 transition-all group-hover:translate-x-0.5 group-hover:text-muted-foreground" />
  );
}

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
      <div class="shrink-0 self-center text-xs">{rowStatus(p, unavailable)}</div>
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

export function PluginDetail({ p, onBack, onDone }: { p: CatalogPlugin | InstalledPlugin; onBack: () => void; onDone: (state: PluginsState) => void }) {
  const [pv, setPv] = useState<PluginPreview | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [agree, setAgree] = useState(false);
  useEffect(() => {
    let dead = false;
    api.plugins.inspect(p.key).then(
      (next) => !dead && setPv(next),
      (e) => !dead && setErr(errText(e))
    );

    return () => {
      dead = true;
      void api.plugins.discard(p.key);
    };
  }, [p.key]);
  const programs = pv?.connectors.filter((connector) => connector.kind === 'command') ?? [];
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

  const installLabel = updating ? copy.settings.plugins.updateTo(pv!.version) : copy.settings.plugins.install;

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
                  {pv.skills.map((skill) => (
                    <li key={skill.name} class="flex flex-col gap-0.5 text-xs">
                      <span class="font-medium">{skill.name}</span>
                      {skill.description && <span class="text-muted-foreground">{skill.description}</span>}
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
                  {pv.connectors.map((connector) => (
                    <li key={connector.name} class="text-xs">
                      <span class="font-medium">{connector.name}</span>{' '}
                      <span class="text-muted-foreground">
                        {connector.kind === 'command' ? copy.settings.plugins.runsProgram : copy.settings.plugins.remoteServer}
                      </span>
                      <code class="mt-0.5 block select-text break-all rounded-sm bg-muted px-1.5 py-1 font-mono text-[11px]">{connector.target}</code>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {pv.unsupported.length > 0 && (
              <section>
                <h4 class="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{copy.settings.plugins.unused}</h4>
                <div class="flex flex-wrap gap-1">
                  {pv.unsupported.map((item) => (
                    <Badge key={item}>{item}</Badge>
                  ))}
                </div>
              </section>
            )}
          </div>
          {pv.warnings.map((warning) => (
            <div key={warning} class="flex items-start gap-1.5 rounded-md bg-warning/10 px-2.5 py-2 text-xs">
              <AlertCircle size={13} class="mt-px shrink-0 text-warning" />
              <span>{warning}</span>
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
              {busy ? copy.settings.plugins.installing : installLabel}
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
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState('');
  const [limit, setLimit] = useState(30);
  const [detail, setDetail] = useState<(CatalogPlugin | InstalledPlugin) | null>(null);
  const [mkts, setMkts] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const call = async (what: string, request: Promise<PluginsState>) => {
    setBusy(what);
    setErr('');
    try {
      setSt(await request);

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

  const catalog = useMemo(() => st?.catalog ?? [], [st?.catalog]);
  const cats = useMemo(() => [...new Set(catalog.map((entry) => entry.category).filter(Boolean))] as string[], [catalog]);
  const needle = query.trim().toLowerCase();
  const hits = useMemo(
    () =>
      catalog.filter(
        (entry) =>
          (!cat || entry.category === cat) &&
          (!needle ||
            `${entry.name} ${entry.displayName ?? ''} ${entry.description} ${entry.author ?? ''} ${(entry.tags ?? []).join(' ')}`
              .toLowerCase()
              .includes(needle))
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
        onDone={(name) => {
          setSt(name);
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
          {st.marketplaces.map((marketplace) => (
            <div key={marketplace.name} class="flex items-center gap-3 rounded-lg border bg-card p-3">
              <div class="min-w-0 flex-1">
                <div class="truncate text-[13px] font-medium">{marketplace.name}</div>
                <div class="truncate text-xs text-muted-foreground">
                  {copy.settings.plugins.market.row(marketplace.source, marketplace.pluginCount, ago(marketplace.updatedAt))}
                </div>
              </div>
              <Button
                size="icon"
                variant="ghost"
                disabled={busy !== null}
                aria-label={copy.settings.plugins.market.refresh(marketplace.name)}
                title={copy.settings.plugins.market.checkNew}
                onClick={() => void call('refresh', api.plugins.refreshMarketplace(marketplace.name))}
              >
                <RotateCw size={14} class={cn(busy === 'refresh' && 'animate-spin')} />
              </Button>
              <ConfirmRemove
                label={copy.settings.plugins.market.remove(marketplace.name)}
                disabled={busy !== null}
                onConfirm={() => void call('rm', api.plugins.removeMarketplace(marketplace.name))}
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

  const toggle = (key: string, on: boolean) => void call('toggle', api.plugins.toggle(key, on));

  return (
    <div class="grid gap-3.5">
      {description && <p class="text-[13px] text-muted-foreground">{description}</p>}

      {marketplaceDialog}
      {!mkts && errBox}

      {tab === 'discover' && (
        <>
          <div class="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div class="relative flex-1">
              <Search size={14} class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                class="pl-9"
                placeholder={copy.settings.plugins.searchCount(st.catalog.length)}
                aria-label={copy.settings.plugins.search}
                value={query}
                onInput={(e) => {
                  setQuery((e.target as HTMLInputElement).value);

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
              {['', ...cats].map((category) => (
                <button
                  key={category}
                  aria-pressed={cat === category}
                  class={cn(
                    'h-6 rounded-full border px-2.5 text-[11px] transition-colors',
                    cat === category ? 'border-primary bg-primary/10 font-medium text-primary' : 'hover:bg-accent'
                  )}
                  onClick={() => {
                    setCat(category);

                    return setLimit(30);
                  }}
                >
                  {category ? formatCategory(category) : copy.common.all}
                </button>
              ))}
            </div>
          )}
          <div class="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {hits.slice(0, limit).map((entry) => (
              <PluginRow key={entry.key} p={entry} onOpen={() => setDetail(entry)} />
            ))}
          </div>
          {hits.length === 0 && <div class="py-8 text-center text-xs text-muted-foreground">{copy.common.noMatch(query)}</div>}
          {hits.length > limit && (
            <Button variant="outline" class="mx-auto" onClick={() => setLimit(limit + 30)}>
              {copy.common.showMore(hits.length - limit)}
            </Button>
          )}
        </>
      )}
      {tab !== 'discover' &&
        (st.installed.length === 0 ? (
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
              const upd = st.catalog.find((entry) => entry.key === i.key)?.updateAvailable;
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
                  <Switch on={i.enabled} onChange={(isOn) => toggle(i.key, isOn)} label={copy.settings.plugins.use(i.name)} disabled={busy !== null} />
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
        ))}
    </div>
  );
}
