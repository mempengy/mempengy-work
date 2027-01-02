import { signal } from '@preact/signals-react';
import { useState } from 'react';
import type { Place } from '@mempengy/shared/places';
import type { AccountIdentity } from '@mempengy/shared/account-identity';
import { Check, ChevronsUpDown, CircleAlert, Cloud, ExternalLink, LogOut, Monitor, Moon, Plus, Settings, Sun, UserRound } from 'lucide-react';
import { api } from '@/api';
import { sidebarOpen } from '@/layout';
import { cloudCondition, placeFilter, places } from '../../state/library';
import type { CloudCondition } from '../../state/place-status';
import { switchPlace } from '../../state/navigation';
import { reconnectCloud } from './reconnect-cloud';
import { accountInitials, accountSubtitle } from './account-footer';
import { ConnectCloudDialog } from './PlacePicker';
import { notice, settingsOpen } from '@/state';
import { openInDesktop, signOutWebSession, webSession } from '../../transport/web-session';
import { Button } from '../ui/button';
import { Modal } from '../ui/dialog';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '../ui/menu';
import { Tip } from '../ui/tooltip';
import { Mark, Peek } from '@mempengy/themes/active-visuals';
import { copy, theme } from '@mempengy/themes/active';
import { cn } from '@/lib/utils';

/** Plays the penguin peek easter egg over the sidebar footer line. */
export const isBrandPeeking = signal(false);

const STATUS_COLORS: Record<CloudCondition, string> = {
  online: 'bg-success',
  offline: 'bg-danger',
  'sign-in-required': 'bg-warning',
  checking: 'bg-muted-foreground'
};

const SUBTITLE_TONE: Record<CloudCondition, string> = {
  online: 'text-muted-foreground',
  checking: 'text-muted-foreground',
  offline: 'text-danger',
  'sign-in-required': 'text-warning'
};

function statusText(condition: CloudCondition): string {
  const words = copy.sidebar.footer;
  const labels: Record<CloudCondition, string> = {
    online: words.active,
    offline: words.offline,
    'sign-in-required': words.signInRequired,
    checking: words.checking
  };

  return labels[condition];
}

export function SidebarFooter({ dark, onToggleTheme }: { dark: boolean; onToggleTheme: () => void }) {
  const session = webSession.value;
  if (session) {
    return <WebFooter hostName={session.host.name} displayName={session.displayName} account={session.account} dark={dark} onToggleTheme={onToggleTheme} />;
  }

  if (places.value.length > 0) {
    return <DesktopAccountFooter dark={dark} onToggleTheme={onToggleTheme} />;
  }

  return <LocalFooter dark={dark} onToggleTheme={onToggleTheme} />;
}

function CloudStatusBanner({ cloud, condition }: { cloud: Place; condition: CloudCondition }) {
  const words = copy.sidebar.footer;

  if (condition === 'offline') {
    return (
      <div role="status" className="enter mb-1.5 flex items-start gap-2 rounded-md border border-danger/30 bg-danger/[0.07] px-2.5 py-1.5 text-xs">
        <CircleAlert size={13} className="mt-0.5 shrink-0 text-danger" />
        <span className="min-w-0 flex-1 leading-snug text-muted-foreground">{words.offlineBanner(cloud.name)}</span>
      </div>
    );
  }

  if (condition === 'sign-in-required') {
    return (
      <div className="enter mb-1.5 flex items-center gap-2 rounded-md border border-warning/35 bg-warning/10 px-2.5 py-1.5 text-xs">
        <CircleAlert size={13} className="shrink-0 text-warning" />
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{words.signInRequired}</span>
        <button type="button" className="shrink-0 font-medium text-primary hover:underline" onClick={() => void reconnectCloud(cloud)}>
          {words.reconnect}
        </button>
      </div>
    );
  }

  return null;
}

function DesktopFooterTriggerContent({ activeCloud, condition }: { activeCloud: Place | null; condition: CloudCondition }) {
  const words = copy.sidebar.footer;

  if (!activeCloud) {
    return (
      <>
        <div aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full bg-primary/10 text-primary">
          <Monitor size={15} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium leading-tight text-foreground">{words.computer}</div>
          <div className="truncate text-[11px] leading-tight text-muted-foreground">{words.localWorkspaceSub}</div>
        </div>
        <ChevronsUpDown size={13} className="shrink-0 text-muted-foreground" />
      </>
    );
  }

  const initials = accountInitials(activeCloud.displayName);
  const status = statusText(condition);
  const secondaryLabel = activeCloud.displayName ? activeCloud.name : status;

  return (
    <>
      <div className="relative grid size-8 shrink-0 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
        <span aria-hidden="true" className="grid place-items-center">
          {initials ?? <UserRound size={16} />}
        </span>
        <span
          className={cn('absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full border-2 border-sidebar', STATUS_COLORS[condition])}
          role="img"
          aria-label={status}
        />
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-medium leading-tight text-foreground">{activeCloud.displayName || activeCloud.name}</div>
        <div className={cn('flex items-center gap-1 truncate text-[11px] leading-tight', SUBTITLE_TONE[condition])}>
          <Cloud size={11} className="shrink-0 opacity-80" />
          <span className="truncate">{secondaryLabel}</span>
        </div>
      </div>
      <ChevronsUpDown size={13} className="shrink-0 text-muted-foreground" />
    </>
  );
}

function DesktopPlaceMenuRow({
  place,
  isSelected,
  onSelect,
  onReconnect
}: {
  place: Place;
  isSelected: boolean;
  onSelect: () => void;
  onReconnect: () => void;
}) {
  const words = copy.sidebar.footer;
  const condition = cloudCondition(place.id);
  const isExpired = condition === 'sign-in-required';
  const isOffline = condition === 'offline';

  return (
    <MenuItem onSelect={onSelect}>
      <Cloud size={14} className={cn('shrink-0', isSelected ? 'text-primary' : 'text-muted-foreground')} />
      <div className="min-w-0 flex-1">
        <div className="truncate">{place.name}</div>
        {isExpired && <div className="truncate text-[11px] text-warning">{words.signInRequired}</div>}
        {isOffline && <div className="truncate text-[11px] text-danger">{words.offline}</div>}
      </div>
      {isExpired ? (
        <Button
          size="xs"
          className="h-6 shrink-0 px-2 text-[11px] font-medium"
          onClick={(event) => {
            event.stopPropagation();
            onReconnect();
          }}
        >
          {words.reconnect}
        </Button>
      ) : (
        <>
          {condition === 'online' && !isSelected && <span className="size-1.5 shrink-0 rounded-full bg-success" />}
          {isOffline && <span className="size-1.5 shrink-0 rounded-full bg-danger" />}
          {isSelected && <Check size={14} className="shrink-0 text-primary" />}
        </>
      )}
    </MenuItem>
  );
}

function DisconnectCloudModal({ target, onClose }: { target: Place | null; onClose: () => void }) {
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const words = copy.sidebar.footer;

  const confirmDisconnect = async () => {
    if (!target || isDisconnecting) {
      return;
    }

    setIsDisconnecting(true);
    try {
      await api.places.remove(target.id);
      onClose();
    } catch {
      notice.value = words.cloudDisconnectFailed;
    } finally {
      setIsDisconnecting(false);
    }
  };

  return (
    <Modal
      open={Boolean(target)}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          onClose();
        }
      }}
      title={target ? words.disconnectConfirmTitle(target.name) : ''}
      description={words.disconnectConfirmDetail}
      footer={
        <div className="ml-auto flex items-center gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {copy.common.cancel}
          </Button>
          <Button type="button" variant="danger" disabled={isDisconnecting} onClick={() => void confirmDisconnect()}>
            {words.disconnectCloud}
          </Button>
        </div>
      }
    >
      <></>
    </Modal>
  );
}

function DesktopAccountHeader({ cloud }: { cloud: Place | null }) {
  if (!cloud) {
    return null;
  }

  const subtitle = accountSubtitle(cloud.account);
  if (!cloud.displayName && !subtitle) {
    return null;
  }

  return (
    <>
      <div className="px-2 py-1.5 text-xs">
        <div className="truncate font-medium text-foreground">{cloud.displayName || cloud.name}</div>
        {subtitle && <div className="truncate text-[11px] text-muted-foreground">{subtitle}</div>}
      </div>
      <MenuSeparator />
    </>
  );
}

function DesktopLocationSection({
  hosts,
  activeCloud,
  onConnect,
  onReconnect
}: {
  hosts: Place[];
  activeCloud: Place | null;
  onConnect: () => void;
  onReconnect: (place: Place) => void;
}) {
  const words = copy.sidebar.footer;

  return (
    <>
      <MenuLabel>{words.runsOnLabel}</MenuLabel>
      <div className="max-h-56 overflow-y-auto">
        <MenuItem onSelect={() => void switchPlace(null)}>
          <Monitor size={14} className={cn('shrink-0', !activeCloud ? 'text-primary' : 'text-muted-foreground')} />
          <span className="min-w-0 flex-1 truncate">{words.computer}</span>
          {!activeCloud && <Check size={14} className="shrink-0 text-primary" />}
        </MenuItem>
        {hosts.map((place) => (
          <DesktopPlaceMenuRow
            key={place.id}
            place={place}
            isSelected={activeCloud?.id === place.id}
            onSelect={() => void switchPlace(place.id)}
            onReconnect={() => onReconnect(place)}
          />
        ))}
      </div>
      <MenuItem onSelect={onConnect}>
        <Plus size={14} className="shrink-0 text-primary" />
        <span className="truncate">{words.connectAnotherCloud}</span>
      </MenuItem>
    </>
  );
}

function DesktopAccountFooter({ dark, onToggleTheme }: { dark: boolean; onToggleTheme: () => void }) {
  const [isConnecting, setIsConnecting] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [disconnectTarget, setDisconnectTarget] = useState<Place | null>(null);
  const words = copy.sidebar.footer;
  const hosts = places.value;
  const activePlaceId = placeFilter.value;
  const activeCloud = activePlaceId ? (hosts.find((place) => place.id === activePlaceId) ?? null) : null;
  const condition: CloudCondition = activeCloud ? cloudCondition(activeCloud.id) : 'online';

  return (
    <div className="relative border-t p-2">
      {isBrandPeeking.value && sidebarOpen.value && <Peek onDone={() => (isBrandPeeking.value = false)} />}
      {activeCloud && <CloudStatusBanner cloud={activeCloud} condition={condition} />}
      <Menu open={isMenuOpen} onOpenChange={setIsMenuOpen}>
        <MenuTrigger asChild>
          <button
            type="button"
            className="flex w-full items-center gap-2.5 rounded-md p-1.5 text-left transition-colors hover:bg-accent data-[state=open]:bg-accent"
          >
            <DesktopFooterTriggerContent activeCloud={activeCloud} condition={condition} />
          </button>
        </MenuTrigger>
        <MenuContent side="top" align="start" className="w-64">
          <DesktopAccountHeader cloud={activeCloud} />
          <DesktopLocationSection
            hosts={hosts}
            activeCloud={activeCloud}
            onConnect={() => setIsConnecting(true)}
            onReconnect={(place) => {
              setIsMenuOpen(false);
              void reconnectCloud(place);
            }}
          />
          <MenuSeparator />
          <MenuItem onSelect={() => (settingsOpen.value = true)}>
            <Settings size={14} />
            {words.settings}
          </MenuItem>
          <MenuItem onSelect={onToggleTheme}>
            {dark ? <Sun size={14} /> : <Moon size={14} />}
            {dark ? words.light : words.dark}
          </MenuItem>
          {activeCloud && (
            <>
              <MenuSeparator />
              <MenuItem className="text-danger data-[highlighted]:text-danger" onSelect={() => setDisconnectTarget(activeCloud)}>
                <LogOut size={14} />
                {words.disconnectCloudConfirm}
              </MenuItem>
            </>
          )}
        </MenuContent>
      </Menu>
      <ConnectCloudDialog open={isConnecting} setOpen={setIsConnecting} />
      <DisconnectCloudModal target={disconnectTarget} onClose={() => setDisconnectTarget(null)} />
    </div>
  );
}

function WebFooter({
  hostName,
  displayName,
  account,
  dark,
  onToggleTheme
}: {
  hostName: string;
  displayName?: string;
  account?: AccountIdentity;
  dark: boolean;
  onToggleTheme: () => void;
}) {
  const status = copy.sidebar.footer.active;
  const initials = accountInitials(displayName);
  const subtitle = accountSubtitle(account) ?? (displayName ? hostName : status);

  return (
    <div className="relative border-t p-2.5">
      {isBrandPeeking.value && sidebarOpen.value && <Peek onDone={() => (isBrandPeeking.value = false)} />}
      <Menu>
        <MenuTrigger asChild>
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-md p-1.5 text-left transition-colors hover:bg-accent data-[state=open]:bg-accent"
          >
            <div aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
              {initials ?? <UserRound size={16} />}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-medium">{displayName || hostName}</div>
              <div className="truncate text-[11px] text-muted-foreground">{subtitle}</div>
            </div>
            <span className={`size-2 shrink-0 rounded-full ${STATUS_COLORS.online}`} role="img" aria-label={status} />
          </button>
        </MenuTrigger>
        <MenuContent side="top" align="start" className="w-56">
          <div className="px-2.5 py-1.5 text-xs">
            <div className="truncate font-medium">{hostName}</div>
            <div className="flex items-center gap-1.5 text-muted-foreground">
              <span className={`inline-block size-1.5 rounded-full ${STATUS_COLORS.online}`} />
              <span>{status}</span>
            </div>
          </div>
          <MenuSeparator />
          <MenuItem
            onSelect={() =>
              void openInDesktop().catch((error: unknown) => (notice.value = error instanceof Error ? error.message : copy.sidebar.footer.desktopConnectFailed))
            }
          >
            <ExternalLink size={14} />
            {copy.sidebar.footer.openInDesktop}
          </MenuItem>
          <MenuItem onSelect={() => (settingsOpen.value = true)}>
            <Settings size={14} />
            {copy.sidebar.footer.settings}
          </MenuItem>
          <MenuItem onSelect={onToggleTheme}>
            {dark ? <Sun size={14} /> : <Moon size={14} />}
            {dark ? copy.sidebar.footer.light : copy.sidebar.footer.dark}
          </MenuItem>
          <MenuSeparator />
          <MenuItem className="text-danger data-[highlighted]:text-danger" onSelect={() => void signOutWebSession()}>
            <LogOut size={14} />
            {copy.sidebar.footer.signOut}
          </MenuItem>
        </MenuContent>
      </Menu>
    </div>
  );
}

function LocalFooter({ dark, onToggleTheme }: { dark: boolean; onToggleTheme: () => void }) {
  return (
    <div className="relative border-t p-3">
      <div className="flex items-center gap-2">
        {isBrandPeeking.value && <Peek onDone={() => (isBrandPeeking.value = false)} />}
        <div className="group/mark flex min-w-0 flex-1 select-none items-center gap-2" onDoubleClick={() => (isBrandPeeking.value = true)}>
          <div className="grid size-7 shrink-0 place-items-center rounded-md bg-primary/10 text-foreground">
            <Mark size={20} blink={false} />
          </div>
          <span className="min-w-0 flex-1 truncate font-brand text-[15px] font-medium">{theme.brand.shortName}</span>
        </div>
        <Tip label={dark ? copy.sidebar.footer.light : copy.sidebar.footer.dark}>
          <Button variant="ghost" size="icon" onClick={onToggleTheme}>
            {dark ? <Sun size={14} /> : <Moon size={14} />}
          </Button>
        </Tip>
        <Tip label={copy.sidebar.footer.settings}>
          <Button variant="ghost" size="icon" onClick={() => (settingsOpen.value = true)}>
            <Settings size={14} />
          </Button>
        </Tip>
      </div>
    </div>
  );
}
