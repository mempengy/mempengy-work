import { Check, Menu as MenuIcon } from 'lucide-react';
import { isContribTab, isUnread, keyOf, type Tab } from '@/tabs';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from '../ui/menu';
import { labelOf, tabMeta } from './tab-labels';
import { useMenuOverNativeView } from './use-menu-over-native-view';
import { featureTab } from '@/contrib-host/registry';
import { copy } from '@mempengy/themes/active';

interface TabListMenuProps {
  threadId: string | null;
  tabs: Tab[];
  activeKey: string | null;
  isBusy: (tab: Tab) => boolean;
  onPick: (key: string) => void;
  /** The tab showing, which may hold a native view. */
  activeTab?: Tab;
}

/** Every open tab in one list, for when the strip is too narrow to show them all. */
export function TabListMenu({ threadId, tabs, activeKey, isBusy, onPick, activeTab }: TabListMenuProps) {
  const { open, onOpenChange, release } = useMenuOverNativeView(activeTab);
  const hasUnread = tabs.some((tab) => isUnread(threadId, keyOf(tab)));

  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <MenuTrigger asChild>
        <Button variant="ghost" size="icon" className="no-drag relative shrink-0" title={copy.pane.tabs.list}>
          <MenuIcon size={14} />
          {/* An unread tab can be scrolled out of the strip, so its dot shows here too. */}
          {hasUnread && <span className="absolute right-1 top-1 size-1.5 rounded-full bg-primary" />}
        </Button>
      </MenuTrigger>
      <MenuContent className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-64 overflow-y-auto" onExited={release}>
        <MenuLabel>{copy.pane.tabs.list}</MenuLabel>
        {tabs.map((tab) => {
          const tabKey = keyOf(tab);
          const isActive = tabKey === activeKey;
          const Icon = tabMeta(tab, threadId).icon;
          const isPulsing = isBusy(tab) && (!isActive || (isContribTab(tab) && !!featureTab(tab.kind)?.pulsesWhenActive));

          return (
            <MenuItem key={tabKey} onSelect={() => onPick(tabKey)}>
              <Icon size={13} className="shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{labelOf(tab, threadId)}</span>
              {(isPulsing || isUnread(threadId, tabKey)) && <span className={cn('size-1.5 shrink-0 rounded-full bg-primary', isPulsing && 'animate-pulse')} />}
              {isActive && <Check size={13} className="shrink-0" />}
            </MenuItem>
          );
        })}
      </MenuContent>
    </Menu>
  );
}
