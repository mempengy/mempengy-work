import { Check, Menu as MenuIcon } from 'lucide-preact';
import { keyOf, type Tab } from '@/tabs';
import { Button } from '../ui/button';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from '../ui/menu';
import { labelOf, tabMeta } from './tab-labels';
import { useMenuOverBrowser } from './use-menu-over-browser';
import { copy } from '../../../../themes/active';

interface TabListMenuProps {
  tabs: Tab[];
  activeKey: string | null;
  isBusy: (tab: Tab) => boolean;
  onPick: (key: string) => void;
  browserTabId?: string;
}

/** Every open tab in one list, for when the strip is too narrow to show them all. */
export function TabListMenu({ tabs, activeKey, isBusy, onPick, browserTabId }: TabListMenuProps) {
  const { open, onOpenChange, release } = useMenuOverBrowser(browserTabId);

  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <MenuTrigger asChild>
        <Button variant="ghost" size="icon" class="no-drag shrink-0" title={copy.pane.tabs.list}>
          <MenuIcon size={14} />
        </Button>
      </MenuTrigger>
      <MenuContent class="max-h-[var(--radix-dropdown-menu-content-available-height)] w-64 overflow-y-auto" onExited={release}>
        <MenuLabel>{copy.pane.tabs.list}</MenuLabel>
        {tabs.map((tab) => {
          const tabKey = keyOf(tab);
          const isActive = tabKey === activeKey;
          const Icon = tabMeta(tab).icon;

          return (
            <MenuItem key={tabKey} onSelect={() => onPick(tabKey)}>
              <Icon size={13} class="shrink-0 text-muted-foreground" />
              <span class="min-w-0 flex-1 truncate">{labelOf(tab)}</span>
              {isBusy(tab) && (!isActive || tab.kind === 'browser') && <span class="size-1.5 shrink-0 animate-pulse rounded-full bg-primary" />}
              {isActive && <Check size={13} class="shrink-0" />}
            </MenuItem>
          );
        })}
      </MenuContent>
    </Menu>
  );
}
