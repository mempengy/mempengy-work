import { LogOut, Moon, Settings, Sun } from 'lucide-preact';
import { useState } from 'preact/hooks';
import { settingsOpen } from '@/state';
import { signOutWebSession, webSession } from '../../transport/web-session';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { Mark, Peek } from '../../../../themes/active-visuals';
import { copy, theme } from '../../../../themes/active';

export function SidebarFooter({ dark, onToggleTheme }: { dark: boolean; onToggleTheme: () => void }) {
  const [peeking, setPeeking] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const session = webSession.value;

  if (session) {
    return (
      <div class="relative border-t p-2.5">
        {menuOpen && (
          <div class="absolute inset-x-2.5 bottom-full z-30 mb-2 space-y-1 rounded-xl border bg-popover p-1.5 text-xs text-popover-foreground shadow-lg">
            <div class="border-b px-2.5 py-1.5">
              <div class="truncate font-medium">{session.host.name}</div>
              <div class="flex items-center gap-1.5 text-muted-foreground">
                <span class="inline-block size-1.5 rounded-full bg-success" />
                <span>{copy.sidebar.footer.active}</span>
              </div>
            </div>
            <button
              type="button"
              class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-accent"
              onClick={() => {
                setMenuOpen(false);
                settingsOpen.value = true;
              }}
            >
              <Settings size={13} />
              <span>{copy.sidebar.footer.settings}</span>
            </button>
            <button
              type="button"
              class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-accent"
              onClick={() => {
                setMenuOpen(false);
                onToggleTheme();
              }}
            >
              {dark ? <Sun size={13} /> : <Moon size={13} />}
              <span>{dark ? copy.sidebar.footer.light : copy.sidebar.footer.dark}</span>
            </button>
            <button
              type="button"
              class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-destructive hover:bg-accent"
              onClick={() => {
                setMenuOpen(false);
                void signOutWebSession();
              }}
            >
              <LogOut size={13} />
              <span>{copy.sidebar.footer.signOut}</span>
            </button>
          </div>
        )}

        <button
          type="button"
          class="flex w-full items-center gap-2 rounded-lg p-1.5 text-left transition-colors hover:bg-accent"
          onClick={() => setMenuOpen((open) => !open)}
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
      </div>
    );
  }

  return (
    <div class="relative flex items-center gap-2 border-t p-3">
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
  );
}
