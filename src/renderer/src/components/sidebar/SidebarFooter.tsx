import { ExternalLink, LogOut, Moon, Settings, Sun } from 'lucide-preact';
import { useState } from 'preact/hooks';
import { notice, settingsOpen } from '@/state';
import { openInDesktop, signOutWebSession, webSession } from '../../transport/web-session';
import { Button } from '../ui/button';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '../ui/menu';
import { Tip } from '../ui/tooltip';
import { Mark, Peek } from '../../../../themes/active-visuals';
import { copy, theme } from '../../../../themes/active';
import { ConnectedClouds } from './ConnectedClouds';

export function SidebarFooter({ dark, onToggleTheme }: { dark: boolean; onToggleTheme: () => void }) {
  const [peeking, setPeeking] = useState(false);
  const session = webSession.value;
  const isPairing = session && new URLSearchParams(window.location.search).has('desktopCallback');

  if (session) {
    return (
      <div class="relative border-t p-2.5">
        <Menu>
          {isPairing && (
            <Button
              size="sm"
              class="mb-2 w-full enter"
              onClick={() => void openInDesktop().catch(() => (notice.value = copy.sidebar.footer.cloudDisconnectFailed))}
            >
              {copy.sidebar.footer.openInDesktop}
            </Button>
          )}
          <MenuTrigger asChild>
            <button
              type="button"
              class="flex w-full items-center gap-2 rounded-lg p-1.5 text-left transition-colors hover:bg-accent data-[state=open]:bg-accent"
            >
              <div class="grid size-7 shrink-0 place-items-center rounded-lg bg-primary/10 text-foreground">
                <Mark size={20} blink={false} />
              </div>
              <div class="min-w-0 flex-1">
                <div class="truncate text-xs font-medium">{session.host.name}</div>
                <div class="truncate text-[11px] text-muted-foreground">{copy.sidebar.footer.active}</div>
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
                void openInDesktop().catch((error: unknown) => (notice.value = error instanceof Error ? error.message : 'Could not connect the desktop app.'))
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
            <MenuItem class="text-destructive focus:text-destructive" onSelect={() => void signOutWebSession()}>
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
      <ConnectedClouds />
      <div class="flex items-center gap-2">
        {peeking && <Peek onDone={() => setPeeking(false)} />}
        <div class="group/mark flex min-w-0 flex-1 select-none items-center gap-2" onDblClick={() => setPeeking(true)}>
          <div class="grid size-7 shrink-0 place-items-center rounded-lg bg-primary/10 text-foreground">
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
