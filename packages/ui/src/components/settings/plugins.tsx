import { useMemo, useState } from 'react';
import type { CatalogPlugin, InstalledPlugin } from '@mempengy/shared/ipc';
import { useSettingsScope } from '../../state/settings-scope';
import { Alert } from '../ui/alert';
import { PanelSkeleton } from '../ui/loading';
import { PluginDetail } from './plugin-detail';
import { Catalog, InstalledList, useCatalogFilter } from './plugin-lists';
import { MarketplaceDialog, NoMarketplaces, OFFICIAL } from './plugin-markets';
import { usePlugins } from './use-plugins';
import { copy } from '@mempengy/themes/active';

interface PluginsProps {
  tab: 'discover' | 'installed';
  description?: string;
  onTabChange: (tab: 'discover' | 'installed') => void;
}

export function Plugins({ tab, description, onTabChange }: PluginsProps) {
  const { api } = useSettingsScope();
  const plugins = usePlugins();
  const { state, busy, err, call } = plugins;
  const [detail, setDetail] = useState<(CatalogPlugin | InstalledPlugin) | null>(null);
  const [isManaging, setIsManaging] = useState(false);
  const catalog = useMemo(() => state?.catalog ?? [], [state?.catalog]);
  const filter = useCatalogFilter(catalog);

  const addMarketplace = async (source: string) => {
    const isAdded = await call('add', api.plugins.addMarketplace(source));
    if (isAdded) {
      setIsManaging(false);
    }

    return isAdded;
  };

  if (!state) {
    return err ? <Alert>{err}</Alert> : <PanelSkeleton hasToolbar cards={6} />;
  }

  if (detail) {
    return (
      <PluginDetail
        p={detail}
        onBack={() => setDetail(null)}
        onDone={(next) => {
          plugins.setState(next);
          setDetail(null);
          onTabChange('installed');
        }}
      />
    );
  }

  const errBox = !isManaging && err && <Alert>{err}</Alert>;
  const intro = description && <p className="text-[13px] text-muted-foreground">{description}</p>;
  const dialog = <MarketplaceDialog open={isManaging} onOpenChange={setIsManaging} plugins={plugins} onAdd={addMarketplace} />;

  if (tab === 'discover' && !state.marketplaces.length) {
    return (
      <div className="grid gap-4">
        {intro}
        <NoMarketplaces
          isBusy={busy !== null}
          isAdding={busy === 'add'}
          onAddOfficial={() => void addMarketplace(OFFICIAL)}
          onAddOwn={() => setIsManaging(true)}
        />
        {errBox}
        {dialog}
        {state.installed.length > 0 && <p className="text-xs text-muted-foreground">{copy.settings.plugins.orphaned(state.installed.length)}</p>}
      </div>
    );
  }

  return (
    <div className="grid gap-3.5">
      {intro}
      {dialog}
      {errBox}
      {tab === 'discover' ? (
        <Catalog state={state} filter={filter} onOpen={setDetail} onMarketplaces={() => setIsManaging(true)} />
      ) : (
        <InstalledList plugins={plugins} onOpen={setDetail} onBrowse={() => onTabChange('discover')} />
      )}
    </div>
  );
}
