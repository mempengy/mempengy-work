import { RotateCw, Store } from 'lucide-react';
import { useState } from 'react';
import { ago } from '@/state';
import { useSettingsScope } from '../../state/settings-scope';
import { cn } from '@/lib/utils';
import { Alert } from '../ui/alert';
import { Button } from '../ui/button';
import { Modal } from '../ui/dialog';
import { Input } from '../ui/input';
import { ConfirmRemove } from './shared';
import type { Plugins } from './use-plugins';
import { copy } from '@mempengy/themes/active';

/** The marketplaces plugins come from. */

export const OFFICIAL = 'anthropics/claude-plugins-official';

interface AddFormProps {
  input: string;
  onInput: (input: string) => void;
  plugins: Plugins;
  onAdd: () => void;
}

function AddForm({ input, onInput, plugins, onAdd }: AddFormProps) {
  return (
    <div className="flex gap-2">
      <Input
        placeholder={copy.settings.plugins.market.example}
        spellCheck={false}
        aria-label={copy.settings.plugins.market.label}
        value={input}
        onChange={(e) => onInput((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => e.key === 'Enter' && input.trim() && onAdd()}
      />
      <Button className="h-9" disabled={!input.trim() || plugins.busy !== null} onClick={onAdd}>
        {plugins.busy === 'add' ? copy.common.adding : copy.common.add}
      </Button>
    </div>
  );
}

interface MarketplaceDialogProps {
  open: boolean;
  onOpenChange: (isOpen: boolean) => void;
  plugins: Plugins;
  onAdd: (source: string) => Promise<boolean>;
}

export function MarketplaceDialog({ open, onOpenChange, plugins, onAdd }: MarketplaceDialogProps) {
  const { api } = useSettingsScope();
  const { busy, err, call } = plugins;
  // Kept here, not in the form, so closing the dialog does not lose what was typed.
  const [input, setInput] = useState('');
  const add = async () => {
    if (await onAdd(input)) {
      setInput('');
    }
  };

  return (
    <Modal open={open} onOpenChange={onOpenChange} title={copy.settings.plugins.market.title} description={copy.settings.plugins.market.manage}>
      <div className="grid gap-3">
        {err && <Alert>{err}</Alert>}
        <div className="grid gap-2">
          {plugins.state!.marketplaces.map((marketplace) => (
            <div key={marketplace.name} className="flex items-center gap-3 rounded-lg border bg-card p-3">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium">{marketplace.name}</div>
                <div className="truncate text-xs text-muted-foreground">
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
                <RotateCw size={14} className={cn(busy === 'refresh' && 'animate-spin')} />
              </Button>
              <ConfirmRemove
                label={copy.settings.plugins.market.remove(marketplace.name)}
                disabled={busy !== null}
                onConfirm={() => void call('rm', api.plugins.removeMarketplace(marketplace.name))}
              />
            </div>
          ))}
        </div>
        <div className="grid gap-2 border-t pt-3">
          <div className="text-xs font-medium">{copy.settings.plugins.market.add}</div>
          <AddForm input={input} onInput={setInput} plugins={plugins} onAdd={() => void add()} />
        </div>
      </div>
    </Modal>
  );
}

/** Shown on Discover before any marketplace has been added. */
export function NoMarketplaces({
  isBusy,
  isAdding,
  onAddOfficial,
  onAddOwn
}: {
  isBusy: boolean;
  isAdding: boolean;
  onAddOfficial: () => void;
  onAddOwn: () => void;
}) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center">
      <Store size={22} className="text-muted-foreground" />
      <div>
        <div className="text-[13px] font-medium">{copy.settings.plugins.market.empty}</div>
        <div className="mx-auto mt-0.5 max-w-sm text-xs text-muted-foreground">{copy.settings.plugins.market.emptyDetail}</div>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button disabled={isBusy} onClick={onAddOfficial}>
          {isAdding ? copy.settings.plugins.market.fetching : copy.settings.plugins.market.addAnthropic}
        </Button>
        <Button variant="outline" disabled={isBusy} onClick={onAddOwn}>
          {copy.settings.plugins.market.addOwn}
        </Button>
      </div>
    </div>
  );
}
