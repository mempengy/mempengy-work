import { ArrowLeft, ArrowRight, PanelLeft, PanelRight } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import { Sidebar } from './components/Sidebar';
import { Chat } from './components/Chat';
import { overlayMode, paneOpen, setPane, setSidebarOpen, sidebarOpen, TRAFFIC_LIGHT_W } from './layout';
import { RightPane } from './components/RightPane';
import {
  activeId,
  appPage,
  composerFocusTick,
  connectProviderAuthState,
  connectProviderUsage,
  goBack,
  goForward,
  initState,
  newThread,
  notice,
  searchOpen,
  settings,
  settingsOpen
} from './state';
import { canGoBack, canGoForward } from './history';
import { connectAgent, ensureLoaded } from './agent';
import { SearchDialog } from './components/SearchDialog';
import { Onboarding } from './components/Onboarding';
import { PluginsWorkspace, SettingsDialog } from './components/SettingsDialog';
import { Button } from './components/ui/button';
import { Tip } from './components/ui/tooltip';
import { ipcErrorMessage } from './lib/errors';
import { cn } from './lib/utils';
import { finishSplash, splashUp } from './splash';
import { copy } from '../../themes/active';

export function App() {
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  // Narrow windows start with the sidebar tucked away; it stays whatever the user picks afterwards.
  const narrow = overlayMode();
  useEffect(() => {
    if (narrow) {
      setSidebarOpen(false);
    }
  }, [narrow]);

  useEffect(() => {
    void initState()
      .catch((e) => (notice.value = ipcErrorMessage(e)))
      .finally(() => finishSplash(() => composerFocusTick.value++)); // the composer could not take focus under the splash
    const off = connectAgent();
    const offUsage = connectProviderUsage();
    const offAuth = connectProviderAuthState();
    const onKey = (e: KeyboardEvent) => {
      if (splashUp() || e.defaultPrevented || (!e.metaKey && !e.ctrlKey) || settings.value?.onboarded === false) {
        return;
      }

      if (e.key === 'k') {
        e.preventDefault();
        searchOpen.value = !searchOpen.value;

        return;
      }

      if (!e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        searchOpen.value = false;
        settingsOpen.value = false;
        void newThread();

        return;
      }

      if (!e.metaKey) {
        return;
      }

      if (e.key === 'b') {
        setSidebarOpen(!sidebarOpen.value);
      }

      if (e.key === '\\') {
        setPane(activeId.value, !paneOpen.value);
      }

      if (!searchOpen.value && !settingsOpen.value && !e.shiftKey && !e.altKey) {
        if (e.key === '[') {
          e.preventDefault();
          void goBack();
        } else if (e.key === ']') {
          e.preventDefault();
          void goForward();
        }
      }
    };

    const onMouseUp = (e: MouseEvent) => {
      if (splashUp() || searchOpen.value || settingsOpen.value) {
        return;
      }

      if (e.button === 3) {
        e.preventDefault();
        void goBack();
      } else if (e.button === 4) {
        e.preventDefault();
        void goForward();
      }
    };

    addEventListener('keydown', onKey);
    addEventListener('mouseup', onMouseUp);

    return () => {
      removeEventListener('keydown', onKey);
      removeEventListener('mouseup', onMouseUp);
      off?.();
      offUsage?.();
      offAuth?.();
    };
  }, []);

  useEffect(() => {
    if (activeId.value) {
      void ensureLoaded(activeId.value);
    }
  }, [activeId.value]);

  return (
    <div class="flex h-full">
      {narrow && (sidebarOpen.value || paneOpen.value) && (
        <div
          class="enter-soft fixed inset-0 z-30 bg-scrim/30"
          onClick={() => {
            setSidebarOpen(false);
            setPane(activeId.value, false);
          }}
        />
      )}
      <Sidebar dark={dark} open={sidebarOpen.value} onToggleTheme={() => setDark((d) => !d)} />
      {appPage.value === 'plugins' ? (
        <PluginsWorkspace />
      ) : (
        <>
          <Chat sidebarOpen={sidebarOpen.value && !narrow} paneOpen={paneOpen.value && !narrow} />
          <RightPane open={paneOpen.value} dark={dark} />
        </>
      )}
      <div class="no-drag fixed top-2.5 z-40 flex h-7 items-center gap-1" style={{ left: TRAFFIC_LIGHT_W }}>
        <Tip label={copy.app.sidebarTitle}>
          <Button variant="ghost" size="icon" aria-label={copy.app.sidebar} onClick={() => setSidebarOpen(!sidebarOpen.value)}>
            <PanelLeft size={15} />
          </Button>
        </Tip>
        <div class="flex items-center gap-0.5">
          <Tip label={copy.app.backTitle}>
            <Button
              variant="ghost"
              size="icon"
              class="disabled:opacity-35"
              disabled={!canGoBack.value}
              aria-label={copy.common.back}
              onClick={() => void goBack()}
            >
              <ArrowLeft size={15} />
            </Button>
          </Tip>
          <Tip label={copy.app.forwardTitle}>
            <Button
              variant="ghost"
              size="icon"
              class="disabled:opacity-35"
              disabled={!canGoForward.value}
              aria-label={copy.app.forward}
              onClick={() => void goForward()}
            >
              <ArrowRight size={15} />
            </Button>
          </Tip>
        </div>
      </div>
      {appPage.value !== 'plugins' && activeId.value !== null && (
        <div class="no-drag fixed right-3 top-2.5 z-40 flex h-7 items-center">
          <Tip label={copy.app.panelTitle}>
            <Button variant="ghost" size="icon" aria-label={copy.app.panel} onClick={() => setPane(activeId.value, !paneOpen.value)}>
              <PanelRight size={15} class={cn('transition-colors', paneOpen.value && 'text-primary')} />
            </Button>
          </Tip>
        </div>
      )}
      <SettingsDialog />
      <SearchDialog />
      {settings.value && !settings.value.onboarded && <Onboarding />}
      {notice.value && !settingsOpen.value && (
        <div class="enter fixed bottom-5 left-1/2 z-[60] flex max-w-md -translate-x-1/2 items-center gap-3 rounded-lg border border-danger/40 bg-popover px-4 py-2.5 text-[13px] shadow-lg">
          <span class="flex-1 select-text">{notice.value}</span>
          <button class="text-muted-foreground hover:text-foreground" onClick={() => (notice.value = null)}>
            {copy.common.dismiss}
          </button>
        </div>
      )}
    </div>
  );
}
