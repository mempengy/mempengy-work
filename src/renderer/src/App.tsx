import { ArrowLeft, ArrowRight, PanelLeft } from 'lucide-preact';
import type { ComponentType } from 'preact';
import { lazy, Suspense } from 'preact/compat';
import { useEffect, useRef, useState } from 'preact/hooks';
import { featurePageById } from './contrib-host/registry';
import type { FeaturePage } from './contrib-host/types';
import { Sidebar } from './components/Sidebar';
import { PaneWorkspace } from './components/PaneWorkspace';
import { api } from './api';
import { focusPane, overlayMode, paneFullWidth, paneOpen, setPane, setPaneFullWidth, setSidebarOpen, sidebarOpen, TRAFFIC_LIGHT_W } from './layout';
import {
  activeId,
  appPage,
  composerFocusTick,
  connectProviderAuthState,
  connectProviderUsage,
  refreshProviderUsage,
  goBack,
  goForward,
  connectOpenRequests,
  connectOtherWindows,
  initState,
  newThread,
  notice,
  searchOpen,
  settings,
  settingsOpen
} from './state';
import { closeFocusedPane, currentWindowId, focusAdjacentPane, getBootOptions } from './state/pane-workspace';
import { canGoBack, canGoForward } from './history';
import { connectAgent, ensureLoaded } from './agent';
import { Button } from './components/ui/button';
import { Tip } from './components/ui/tooltip';
import { ipcErrorMessage } from './lib/errors';
import { cn } from './lib/utils';
import { whenQuiet } from './lib/idle';
import { finishSplash, splashUp } from './splash';
import { copy } from '../../themes/active';
import { DesktopAuthorize, hasDesktopPairingRequest } from './components/DesktopAuthorize';
import { webSession } from './transport/web-session';

const SearchDialog = lazy(() => import('./components/SearchDialog').then((module) => ({ default: module.SearchDialog })));
const Onboarding = lazy(() => import('./components/Onboarding').then((module) => ({ default: module.Onboarding })));
const SettingsDialog = lazy(() => import('./components/SettingsDialog').then((module) => ({ default: module.SettingsDialog })));
const PluginsWorkspace = lazy(() => import('./components/SettingsDialog').then((module) => ({ default: module.PluginsWorkspace })));

// Keep Radix mounted after first use so it can finish closing and restore keyboard focus.
function DeferredDialog({ open, Dialog }: { open: boolean; Dialog: ComponentType }) {
  const requested = useRef(false);
  requested.current ||= open;

  return requested.current ? (
    <Suspense fallback={null}>
      <Dialog />
    </Suspense>
  ) : null;
}

/** Dispatches Cmd+Alt+Arrow to focus the nearest split pane in that direction. */
function runPaneFocusKey(e: KeyboardEvent): boolean {
  if (!e.altKey || e.shiftKey || appPage.value !== 'chat') {
    return false;
  }

  if (e.key === 'ArrowLeft') {
    return focusAdjacentPane('left');
  }

  if (e.key === 'ArrowRight') {
    return focusAdjacentPane('right');
  }

  if (e.key === 'ArrowUp') {
    return focusAdjacentPane('up');
  }

  if (e.key === 'ArrowDown') {
    return focusAdjacentPane('down');
  }

  return false;
}

/** The shortcuts with no other modifier rules: sidebar, side pane, pane close, focus, back and forward. They take Cmd only. */
function runCommandKey(e: KeyboardEvent) {
  // Behind Search, Settings or another dialog, the panes are out of reach: Cmd+W must not close one the user cannot see.
  if (searchOpen.value || settingsOpen.value || document.querySelector('[role=dialog][data-state=open]')) {
    if (e.key.toLowerCase() === 'w') {
      e.preventDefault(); // nor the window
    }

    return;
  }

  if (runPaneFocusKey(e)) {
    e.preventDefault();

    return;
  }

  if (e.key === 'b') {
    e.preventDefault();
    setSidebarOpen(!sidebarOpen.value);
  }

  if (e.key.toLowerCase() === 'w' && !e.shiftKey && !e.altKey) {
    if (appPage.value === 'chat' && closeFocusedPane()) {
      e.preventDefault();
    }

    return;
  }

  // Off the chat page the panes are not on screen.
  const isChatPage = appPage.value === 'chat';
  if (isChatPage && e.key === '\\' && !e.shiftKey) {
    e.preventDefault();
    setPane(activeId.value, !paneOpen.value);
  } else if (isChatPage && e.shiftKey && (e.code === 'Backslash' || e.key === '|')) {
    e.preventDefault();
    setPaneFullWidth(activeId.value, !(paneOpen.value && paneFullWidth.value));
  }

  if (e.shiftKey || e.altKey) {
    return;
  }

  if (e.key === '[') {
    e.preventDefault();
    void goBack();
  } else if (e.key === ']') {
    e.preventDefault();
    void goForward();
  }
}

function isPrimaryModifier(e: KeyboardEvent): boolean {
  const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);

  return isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

function onKey(e: KeyboardEvent) {
  if (splashUp() || e.defaultPrevented || !isPrimaryModifier(e) || settings.value?.onboarded === false) {
    return;
  }

  const key = e.key.toLowerCase();
  if (key === 'k' && !e.shiftKey && !e.altKey) {
    e.preventDefault();
    searchOpen.value = !searchOpen.value;
  } else if ((!e.shiftKey && !e.altKey && key === 'n') || (e.shiftKey && !e.altKey && key === 'o')) {
    e.preventDefault();
    searchOpen.value = false;
    settingsOpen.value = false;
    void newThread();
  } else {
    runCommandKey(e);
  }
}

/** The back and forward buttons of a mouse. */
function onMouseUp(e: MouseEvent) {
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
}

/** Start-up, the app's live connections and its window-wide shortcuts. */
function useAppConnections() {
  useEffect(() => {
    const bootOptions = getBootOptions();
    if (!bootOptions.sidebarOpen) {
      setSidebarOpen(false);
    }

    if (window.pengy) {
      void api.windows.id().then((windowId) => {
        currentWindowId.value = windowId;
      });
    }

    let cancelUsage: (() => void) | undefined;
    let disposed = false;
    const uncover = () => finishSplash(() => composerFocusTick.value++);
    const started = initState(uncover)
      .catch((e) => (notice.value = ipcErrorMessage(e)))
      .finally(() => {
        uncover();
        if (!disposed) {
          cancelUsage = whenQuiet(() => void refreshProviderUsage());
        }
      });
    const offOpen = connectOpenRequests(started);
    const off = connectAgent();
    const offUsage = connectProviderUsage();
    const offAuth = connectProviderAuthState();
    const offWindows = connectOtherWindows();
    addEventListener('keydown', onKey);
    addEventListener('mouseup', onMouseUp);

    return () => {
      removeEventListener('keydown', onKey);
      removeEventListener('mouseup', onMouseUp);
      disposed = true;
      cancelUsage?.();

      offOpen?.();
      off?.();
      offUsage?.();
      offAuth?.();
      offWindows?.();
    };
  }, []);
}

export function App() {
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  const [isPairingDismissed, setIsPairingDismissed] = useState(false);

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

  useAppConnections();
  const isOnPlugins = appPage.value === 'plugins';
  const activeFeaturePage = appPage.value.startsWith('contrib:') ? featurePageById(appPage.value) : undefined;
  const isOverlayPage = isOnPlugins || Boolean(activeFeaturePage);

  useEffect(() => {
    if (activeId.value) {
      ensureLoaded(activeId.value).catch((e) => (notice.value = ipcErrorMessage(e)));
    }
    // `activeId.value` is a signal read, listed so the chat is loaded when it changes.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [activeId.value]);

  // oxlint-disable-next-line react/exhaustive-deps -- the signal is a real trigger: the sidebar and shortcuts follow the focused chat
  useEffect(() => focusPane(activeId.value), [activeId.value]);

  const showDesktopPairing = !!webSession.value && hasDesktopPairingRequest() && !isPairingDismissed;
  if (showDesktopPairing) {
    return <DesktopAuthorize onDismiss={() => setIsPairingDismissed(true)} />;
  }

  return (
    <div class="flex h-full overflow-hidden">
      {narrow && sidebarOpen.value && <div class="enter-soft fixed inset-0 z-30 bg-scrim/30" onClick={() => setSidebarOpen(false)} />}
      <Sidebar dark={dark} open={sidebarOpen.value} onToggleTheme={() => setDark((isDark) => !isDark)} />
      <div class="relative flex min-w-0 flex-1">
        {/* The chats stay in place behind full-page overlays: taking them down would lose how the window is split. */}
        <div class={cn('flex min-w-0 flex-1', isOverlayPage && 'opacity-0')} inert={isOverlayPage}>
          <PaneWorkspace dark={dark} narrow={narrow} />
        </div>
        {isOnPlugins && (
          <div class="absolute inset-0 flex">
            <Suspense fallback={copy.common.loading}>
              <PluginsWorkspace />
            </Suspense>
          </div>
        )}
        {activeFeaturePage && (
          <div class="absolute inset-0 flex">
            <FeaturePageHost page={activeFeaturePage} dark={dark} />
          </div>
        )}
      </div>
      <TitleBarControls />
      <DeferredDialog open={settingsOpen.value} Dialog={SettingsDialog} />
      <DeferredDialog open={searchOpen.value} Dialog={SearchDialog} />
      {settings.value && !settings.value.onboarded && (
        <Suspense fallback={<div class="fixed inset-0 z-50 grid place-items-center bg-background">{copy.common.loading}</div>}>
          <Onboarding />
        </Suspense>
      )}
      {notice.value && !settingsOpen.value && <NoticeToast />}
    </div>
  );
}

function FeaturePageHost({ page, dark }: { page: FeaturePage; dark: boolean }) {
  const [Loaded, setLoaded] = useState<ComponentType<{ dark: boolean }> | null>(null);

  useEffect(() => {
    let active = true;
    setLoaded(null);
    void page
      .load()
      .then((module) => {
        if (active) {
          setLoaded(() => module.default);
        }
      })
      .catch((e) => {
        if (active) {
          notice.value = ipcErrorMessage(e);
        }
      });

    return () => {
      active = false;
    };
  }, [page]);

  if (!Loaded) {
    return (
      <main class="flex min-w-0 flex-1 flex-col bg-background">
        <div class="drag h-12 shrink-0" />
        <div class="grid min-h-0 flex-1 place-items-center text-xs text-muted-foreground">{copy.common.loading}</div>
      </main>
    );
  }

  return <Loaded dark={dark} />;
}

/** The sidebar toggle with back and forward, over the window's title bar. */
function TitleBarControls() {
  return (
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
  );
}

function NoticeToast() {
  return (
    <div class="enter fixed bottom-5 left-1/2 z-[60] flex max-w-md -translate-x-1/2 items-center gap-3 rounded-lg border border-danger/40 bg-popover px-4 py-2.5 text-[13px] shadow-lg">
      <span class="flex-1 select-text">{notice.value}</span>
      <button class="text-muted-foreground hover:text-foreground" onClick={() => (notice.value = null)}>
        {copy.common.dismiss}
      </button>
    </div>
  );
}
