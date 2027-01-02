import { Puzzle, Search, Store } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { CatalogPlugin, InstalledPlugin, PluginsState } from '@mempengy/shared/ipc';
import { useSettingsScope } from '../../state/settings-scope';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Switch } from '../ui/switch';
import { ConfirmRemove } from './shared';
import { Mark, PluginRow, formatCategory, formatPluginTitle } from './plugin-row';
import type { Plugins } from './use-plugins';
import { copy } from '@mempengy/themes/active';

/** The two lists of plugins: what the marketplaces offer, and what is installed. */

const PAGE = 30;

/** What was typed and picked above the catalog. A change goes back to the first page. */
export function useCatalogFilter(catalog: CatalogPlugin[]) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const categories = useMemo(() => [...new Set(catalog.map((entry) => entry.category).filter(Boolean))] as string[], [catalog]);
  const needle = query.trim().toLowerCase();
  const hits = useMemo(
    () =>
      catalog.filter(
        (entry) =>
          (!category || entry.category === category) &&
          (!needle ||
            `${entry.name} ${entry.displayName ?? ''} ${entry.description} ${entry.author ?? ''} ${(entry.tags ?? []).join(' ')}`
              .toLowerCase()
              .includes(needle))
      ),
    [catalog, category, needle]
  );

  return {
    query,
    search: (text: string) => {
      setQuery(text);
      setLimit(PAGE);
    },
    category,
    pick: (next: string) => {
      setCategory(next);
      setLimit(PAGE);
    },
    categories,
    hits,
    limit,
    showMore: () => setLimit(limit + PAGE)
  };
}

type CatalogFilter = ReturnType<typeof useCatalogFilter>;

function Categories({ filter }: { filter: CatalogFilter }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {['', ...filter.categories].map((category) => (
        <button
          key={category}
          aria-pressed={filter.category === category}
          className={cn(
            'h-6 rounded-full border px-2.5 text-[11px] transition-colors',
            filter.category === category ? 'border-primary bg-primary/10 font-medium text-primary' : 'hover:bg-accent'
          )}
          onClick={() => filter.pick(category)}
        >
          {category ? formatCategory(category) : copy.common.all}
        </button>
      ))}
    </div>
  );
}

interface CatalogProps {
  state: PluginsState;
  filter: CatalogFilter;
  onOpen: (plugin: CatalogPlugin) => void;
  onMarketplaces: () => void;
}

export function Catalog({ state, filter, onOpen, onMarketplaces }: CatalogProps) {
  const { hits, limit, query } = filter;

  return (
    <>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            className="pl-9"
            placeholder={copy.settings.plugins.searchCount(state.catalog.length)}
            aria-label={copy.settings.plugins.search}
            value={query}
            onChange={(e) => filter.search((e.target as HTMLInputElement).value)}
          />
        </div>
        <Button variant="outline" className="h-9 shrink-0" onClick={onMarketplaces}>
          <Store size={14} />
          {copy.settings.plugins.market.count(state.marketplaces.length)}
        </Button>
      </div>
      {filter.categories.length > 1 && <Categories filter={filter} />}
      <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
        {hits.slice(0, limit).map((entry) => (
          <PluginRow key={entry.key} p={entry} onOpen={() => onOpen(entry)} />
        ))}
      </div>
      {hits.length === 0 && <div className="py-8 text-center text-xs text-muted-foreground">{copy.common.noMatch(query)}</div>}
      {hits.length > limit && (
        <Button variant="outline" className="mx-auto" onClick={filter.showMore}>
          {copy.common.showMore(hits.length - limit)}
        </Button>
      )}
    </>
  );
}

interface InstalledRowProps {
  plugin: InstalledPlugin;
  plugins: Plugins;
  onOpen: () => void;
}

function InstalledRow({ plugin, plugins, onOpen }: InstalledRowProps) {
  const { api } = useSettingsScope();
  const hasUpdate = plugins.state!.catalog.find((entry) => entry.key === plugin.key)?.updateAvailable;
  const title = formatPluginTitle(plugin.name, plugin.displayName);
  const isBusy = plugins.busy !== null;
  const facts = [
    plugin.version && copy.common.version(plugin.version),
    copy.settings.plugins.skillTotal(plugin.skills),
    copy.settings.plugins.connectorTotal(plugin.connectors),
    plugin.marketplace
  ];

  return (
    <div className="flex items-center gap-3 rounded-lg border bg-card px-3.5 py-3">
      <Mark name={title} />
      <button className="min-w-0 flex-1 text-left" onClick={onOpen}>
        <div className={cn('truncate text-[13px] font-medium', !plugin.enabled && 'text-muted-foreground')}>{title}</div>
        <div className="truncate text-xs text-muted-foreground">{facts.filter(Boolean).join(' · ')}</div>
      </button>
      {hasUpdate && (
        <Button size="sm" onClick={onOpen}>
          {copy.common.update}
        </Button>
      )}
      <Switch
        on={plugin.enabled}
        onChange={(isOn) => void plugins.call('toggle', api.plugins.toggle(plugin.key, isOn))}
        label={copy.settings.plugins.use(plugin.name)}
        disabled={isBusy}
      />
      <ConfirmRemove
        label={copy.settings.plugins.uninstall(plugin.name)}
        disabled={isBusy}
        onConfirm={() => void plugins.call('rm', api.plugins.uninstall(plugin.key))}
      />
    </div>
  );
}

interface InstalledListProps {
  plugins: Plugins;
  onOpen: (plugin: InstalledPlugin) => void;
  onBrowse: () => void;
}

export function InstalledList({ plugins, onOpen, onBrowse }: InstalledListProps) {
  const { personaName } = useSettingsScope();
  const { installed } = plugins.state!;
  if (installed.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center">
        <Puzzle size={22} className="text-muted-foreground" />
        <div>
          <div className="text-[13px] font-medium">{copy.settings.plugins.noneInstalled}</div>
          <div className="mx-auto mt-0.5 max-w-sm text-xs text-muted-foreground">{copy.settings.plugins.noneInstalledDetail}</div>
        </div>
        <Button size="sm" variant="outline" onClick={onBrowse}>
          {copy.settings.plugins.browse}
        </Button>
      </div>
    );
  }

  return (
    <div className="grid gap-2">
      {installed.map((plugin) => (
        <InstalledRow key={plugin.key} plugin={plugin} plugins={plugins} onOpen={() => onOpen(plugin)} />
      ))}
      <p className="px-1 text-xs text-muted-foreground">{copy.settings.plugins.offNote(personaName())}</p>
    </div>
  );
}
