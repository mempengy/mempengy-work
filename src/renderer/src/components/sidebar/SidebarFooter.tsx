import { Moon, Settings, Sun } from 'lucide-preact';
import { useState } from 'preact/hooks';
import { settingsOpen } from '@/state';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { Mark, Peek } from '../../../../themes/active-visuals';
import { copy, theme } from '../../../../themes/active';

export function SidebarFooter({ dark, onToggleTheme }: { dark: boolean; onToggleTheme: () => void }) {
  const [peeking, setPeeking] = useState(false);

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
