import { signal } from '@preact/signals-react';
import type { Place } from '@mempengy/shared/places';
import type { AccountIdentity } from '@mempengy/shared/account-identity';
import { ExternalLink, LogOut, Moon, Settings, Sun, UserRound } from 'lucide-react';
import { sidebarOpen } from '@/layout';
import { currentPlace } from '@/api';
import { cloudCondition, places } from '../../state/library';
import type { CloudCondition } from '../../state/place-status';
import { reconnectCloud } from './reconnect-cloud';
import { accountInitials, accountSubtitle } from './account-footer';
import { notice, settingsOpen } from '@/state';
import { openInDesktop, signOutWebSession, webSession } from '../../transport/web-session';
import { Button } from '../ui/button';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '../ui/menu';
import { Tip } from '../ui/tooltip';
import { Mark, Peek } from '@mempengy/themes/active-visuals';
import { copy, theme } from '@mempengy/themes/active';

/** Plays the penguin peek easter egg over the sidebar footer line. */
export const isBrandPeeking = signal(false);

const STATUS_COLORS: Record<CloudCondition, string> = {
  online: 'bg-success',
  offline: 'bg-danger',
  'sign-in-required': 'bg-warning',
  checking: 'bg-muted-foreground'
};

export function SidebarFooter({ dark, onToggleTheme }: { dark: boolean; onToggleTheme: () => void }) {
  const session = webSession.value;
  const cloud = places.value.find((place) => place.id === currentPlace.value);
  const host = session?.host ?? cloud;
  const displayName = session ? session.displayName : cloud?.displayName;
  const account = session ? session.account : cloud?.account;

  if (host) {
    return (
      <CloudFooter hostName={host.name} displayName={displayName} account={account} cloud={cloud} isWeb={!!session} dark={dark} onToggleTheme={onToggleTheme} />
    );
  }

  return <LocalFooter dark={dark} onToggleTheme={onToggleTheme} />;
}

function CloudFooter({
  hostName,
  displayName,
  account,
  cloud,
  isWeb,
  dark,
  onToggleTheme
}: {
  hostName: string;
  displayName?: string;
  account?: AccountIdentity;
  cloud?: Place;
  isWeb: boolean;
  dark: boolean;
  onToggleTheme: () => void;
}) {
  const condition: CloudCondition = cloud && !isWeb ? cloudCondition(cloud.id) : 'online';
  const status = {
    online: copy.sidebar.footer.active,
    offline: copy.sidebar.footer.offline,
    'sign-in-required': copy.sidebar.footer.signInRequired,
    checking: copy.sidebar.footer.checking
  }[condition];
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
            <span className={`size-2 shrink-0 rounded-full ${STATUS_COLORS[condition]}`} role="img" aria-label={status} />
          </button>
        </MenuTrigger>
        <MenuContent side="top" align="start" className="w-56">
          <div className="px-2.5 py-1.5 text-xs">
            <div className="truncate font-medium">{hostName}</div>
            <div className="flex items-center gap-1.5 text-muted-foreground">
              <span className={`inline-block size-1.5 rounded-full ${STATUS_COLORS[condition]}`} />
              <span>{status}</span>
            </div>
          </div>
          <MenuSeparator />
          {isWeb && (
            <MenuItem
              onSelect={() =>
                void openInDesktop().catch(
                  (error: unknown) => (notice.value = error instanceof Error ? error.message : copy.sidebar.footer.desktopConnectFailed)
                )
              }
            >
              <ExternalLink size={14} />
              {copy.sidebar.footer.openInDesktop}
            </MenuItem>
          )}
          {cloud && condition === 'sign-in-required' && <MenuItem onSelect={() => void reconnectCloud(cloud)}>{copy.sidebar.footer.reconnect}</MenuItem>}
          <MenuItem onSelect={() => (settingsOpen.value = true)}>
            <Settings size={14} />
            {copy.sidebar.footer.settings}
          </MenuItem>
          <MenuItem onSelect={onToggleTheme}>
            {dark ? <Sun size={14} /> : <Moon size={14} />}
            {dark ? copy.sidebar.footer.light : copy.sidebar.footer.dark}
          </MenuItem>
          {isWeb && (
            <>
              <MenuSeparator />
              <MenuItem className="text-danger data-[highlighted]:text-danger" onSelect={() => void signOutWebSession()}>
                <LogOut size={14} />
                {copy.sidebar.footer.signOut}
              </MenuItem>
            </>
          )}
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
