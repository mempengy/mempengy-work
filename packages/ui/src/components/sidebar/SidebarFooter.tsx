import { signal } from '@preact/signals';
import { Cloud, ExternalLink, LogOut, Moon, Settings, Sun } from 'lucide-preact';
import { sidebarOpen } from '@/layout';
import { currentPlace } from '@/api';
import { places } from '../../state/library';
import { notice, settingsOpen } from '@/state';
import { openInDesktop, signOutWebSession, webSession } from '../../transport/web-session';
import { Button } from '../ui/button';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '../ui/menu';
import { Tip } from '../ui/tooltip';
import { Mark, Peek } from '@mempengy/themes/active-visuals';
import { copy, theme } from '@mempengy/themes/active';

/** Plays the penguin peek easter egg over the sidebar footer line. */
export const isBrandPeeking = signal(false);

export function SidebarFooter({ dark, onToggleTheme }: { dark: boolean; onToggleTheme: () => void }) {
  const session = webSession.value;
  const cloud = places.value.find((place) => place.id === currentPlace.value);

  if (session) {
    return (
      <div class="relative border-t p-2.5">
        {isBrandPeeking.value && sidebarOpen.value && <Peek onDone={() => (isBrandPeeking.value = false)} />}
        <Menu>
          <MenuTrigger asChild>
            <button
              type="button"
              class="flex w-full items-center gap-2 rounded-md p-1.5 text-left transition-colors hover:bg-accent data-[state=open]:bg-accent"
            >
              <div class="grid size-7 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">
                <Cloud size={15} />
              </div>
              <div class="min-w-0 flex-1">
                <div class="truncate text-xs font-medium">{session.displayName || session.host.name}</div>
                <div class="truncate text-[11px] text-muted-foreground">{session.displayName ? session.host.name : copy.sidebar.footer.active}</div>
              </div>
              <span class="size-2 shrink-0 rounded-full bg-success" />
            </button>
          </MenuTrigger>
          <MenuContent side="top" align="start" class="w-56">
            <div class="px-2.5 py-1.5 text-xs">
              <div class="truncate font-medium">{session.host.name}</div>
              <div class="flex items-center gap-1.5 text-muted-foreground">
                <span class="inline-block size-1.5 rounded-full bg-success" />
                <span>{copy.sidebar.footer.active}</span>
              </div>
            </div>
            <MenuSeparator />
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
            <MenuItem onSelect={() => (settingsOpen.value = true)}>
              <Settings size={14} />
              {copy.sidebar.footer.settings}
            </MenuItem>
            <MenuItem onSelect={onToggleTheme}>
              {dark ? <Sun size={14} /> : <Moon size={14} />}
              {dark ? copy.sidebar.footer.light : copy.sidebar.footer.dark}
            </MenuItem>
            <MenuSeparator />
            <MenuItem class="text-danger data-[highlighted]:text-danger" onSelect={() => void signOutWebSession()}>
              <LogOut size={14} />
              {copy.sidebar.footer.signOut}
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>
    );
  }

  return (
    <div class="relative border-t p-3">
      {cloud && (
        <div class="mb-2 min-w-0 px-1">
          <div class="truncate text-xs font-medium">{cloud.displayName || cloud.name}</div>
          {cloud.displayName && <div class="truncate text-[11px] text-muted-foreground">{cloud.name}</div>}
        </div>
      )}
      <div class="flex items-center gap-2">
        {isBrandPeeking.value && <Peek onDone={() => (isBrandPeeking.value = false)} />}
        <div class="group/mark flex min-w-0 flex-1 select-none items-center gap-2" onDblClick={() => (isBrandPeeking.value = true)}>
          <div class="grid size-7 shrink-0 place-items-center rounded-md bg-primary/10 text-foreground">
            <Mark size={20} blink={false} />
          </div>
          <span class="min-w-0 flex-1 truncate font-brand text-[15px] font-medium">{theme.brand.shortName}</span>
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
