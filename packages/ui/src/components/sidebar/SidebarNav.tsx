import { Briefcase, Code, Plus, Puzzle, Search } from 'lucide-react';
import { THREAD_MODES } from '@mempengy/shared/events';
import { featurePages } from '@/contrib-host/registry';
import { appPage, appMode, newThread, openFeaturePage, openPlugins, searchOpen, setAppMode } from '@/state';
import { renderSurface } from '@/surface';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { copy } from '@mempengy/themes/active';

function ModeSwitch() {
  return (
    <div role="tablist" aria-label={copy.sidebar.nav.mode} className="relative grid grid-cols-2 rounded-md bg-muted p-1">
      <div
        aria-hidden
        className={cn(
          'pointer-events-none absolute inset-y-1 left-1 w-[calc(50%-4px)] rounded-sm bg-background shadow-card transition-transform duration-200 ease-[var(--ease)]',
          appMode.value === 'code' && 'translate-x-full'
        )}
      />
      {THREAD_MODES.map((mode) => {
        const Icon = mode.id === 'code' ? Code : Briefcase;
        const on = appMode.value === mode.id;

        return (
          <button
            key={mode.id}
            type="button"
            role="tab"
            aria-selected={on}
            title={mode.hint}
            className={cn(
              'relative z-10 flex h-7 items-center justify-center gap-1.5 rounded-sm text-[13px] transition-colors',
              on ? 'font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'
            )}
            onClick={() => void setAppMode(mode.id)}
          >
            <Icon size={13} /> {mode.label}
          </button>
        );
      })}
    </div>
  );
}

/** The top of the sidebar: work or code, a new chat, search and the plugins page. */
export function SidebarNav() {
  return (
    <div className="space-y-2 px-3">
      <ModeSwitch />
      <Button className="w-full justify-start" variant="outline" onClick={() => void newThread()}>
        <Plus size={14} />
        {copy.sidebar.nav.newChat}
        <kbd className="ml-auto rounded-sm border px-1 font-mono text-[11px] font-normal text-muted-foreground">
          {renderSurface() === 'web' ? copy.sidebar.nav.newChatKeysWeb : copy.sidebar.nav.newChatKeys}
        </kbd>
      </Button>
      <div className="space-y-1">
        <button
          type="button"
          className="flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-[13px] text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
          onClick={() => (searchOpen.value = true)}
        >
          <Search size={13} />
          <span>{copy.sidebar.nav.search}</span>
          <kbd className="ml-auto rounded-sm border px-1 font-mono text-[11px]">{copy.sidebar.nav.searchKeys}</kbd>
        </button>
        <button
          className={cn(
            'flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-[13px] transition-colors',
            appPage.value === 'plugins' ? 'bg-accent font-medium text-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
          )}
          aria-current={appPage.value === 'plugins' ? 'page' : undefined}
          onClick={() => openPlugins()}
        >
          <Puzzle size={13} />
          <span>{copy.sidebar.nav.plugins}</span>
        </button>
        {featurePages(appMode.value).map((page) => {
          const PageIcon = page.icon;
          const active = appPage.value === page.id;
          const busy = page.isBusy?.() ?? false;

          return (
            <button
              key={page.id}
              type="button"
              className={cn(
                'flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-[13px] transition-colors',
                active ? 'bg-accent font-medium text-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
              )}
              aria-current={active ? 'page' : undefined}
              onClick={() => openFeaturePage(page.id)}
            >
              <PageIcon size={13} />
              <span className="truncate">{page.label}</span>
              {busy && <span className="ml-auto size-2 shrink-0 animate-pulse rounded-full bg-primary" />}
            </button>
          );
        })}
      </div>
    </div>
  );
}
