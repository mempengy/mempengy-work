import { ArrowLeft, ArrowRight, CircleStop, Globe, Lock, RotateCw, Hand, SquareDashedMousePointer, X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type WheelEvent as ReactWheelEvent
} from 'react';
import {
  activateTab,
  appPage,
  closeTabEverywhere,
  notice,
  openTab,
  placeOf,
  places,
  renderSurface,
  settings,
  paneFor,
  isThreadDragging,
  usePaneContext,
  usePaneThread,
  usePaneThreadId,
  ipcErrorMessage,
  dragging,
  menusOverNativeView,
  overlays,
  supportsNativeCapture,
  resizeIntent,
  type ContribTab,
  cn
} from '@mempengy/feature-api/renderer';
import { chatModelOf, seesImages, copy, findModel } from '@mempengy/shared/feature-api/shared';
import { copy as browserCopy } from '@mempengy/shared/features/browser/copy';
import { useAnimatedPresence } from '@mempengy/ui/components/ui/motion';
import { Tip } from '@mempengy/ui/components/ui/tooltip';
import { AreaAsk, type Shot } from './AreaAsk';
import {
  BROWSER_TAB,
  browserFrames,
  browserInfo,
  browserLabel,
  browserPreviews,
  closeBrowserView,
  loadThreadBrowserMode,
  navigateTab,
  newBrowserTabId,
  setThreadBrowserMode,
  threadBrowserMode
} from './state';
import { Button } from '@mempengy/ui/components/ui/button';
import { browserApi } from './api';
import { createResizeFreeze, type Still } from './resize-freeze';
import { FakeBrowserPage } from '../dev/FakeBrowserPage';

async function captureStill(tabId: string, size?: { width: number; height: number }) {
  const src = await browserApi.still(tabId, size);
  if (!src) {
    return null;
  }

  const image = new Image();
  image.src = src;
  await image.decode();

  return src;
}

/** Room left clear around the page between split panes: the native view draws over the HTML, including the line that resizes the panes. */
const SPLIT_GAP = 2;

interface Insets {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const NO_INSETS: Insets = { left: 0, top: 0, right: 0, bottom: 0 };

const sameInsets = (first: Insets, second: Insets) =>
  first.left === second.left && first.top === second.top && first.right === second.right && first.bottom === second.bottom;

/** How far the page stops short of each side of its slot. Between split panes the sides that are not the window's edge leave room for the dividers. */
function insetsOf(rect: DOMRect, isSplit: boolean): Insets {
  if (!isSplit) {
    return NO_INSETS;
  }

  return {
    left: rect.left > 0 ? SPLIT_GAP : 0,
    top: rect.top > 0 ? SPLIT_GAP : 0,
    right: rect.right < innerWidth - 1 ? SPLIT_GAP : 0,
    bottom: rect.bottom < innerHeight - 1 ? SPLIT_GAP : 0
  };
}

/** The slot as the page should fill it. */
function pageRect(rect: DOMRect, isSplit: boolean): DOMRect {
  const { left, top, right, bottom } = insetsOf(rect, isSplit);

  return { x: rect.x + left, y: rect.y + top, width: rect.width - left - right, height: rect.height - top - bottom } as DOMRect;
}

/** Maps a pointer event inside an `object-contain` livestream image to CDP viewport coordinates. */
function framePoint(
  event: { clientX: number; clientY: number },
  image: HTMLImageElement,
  frameWidth: number,
  frameHeight: number
): { x: number; y: number } | null {
  const rect = image.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0 || frameWidth <= 0 || frameHeight <= 0) {
    return null;
  }

  const scale = Math.min(rect.width / frameWidth, rect.height / frameHeight);
  const drawnWidth = frameWidth * scale;
  const drawnHeight = frameHeight * scale;
  const offsetX = rect.left + (rect.width - drawnWidth) / 2;
  const offsetY = rect.top + (rect.height - drawnHeight) / 2;
  const x = Math.round((event.clientX - offsetX) / scale);
  const y = Math.round((event.clientY - offsetY) / scale);
  if (x < 0 || y < 0 || x > frameWidth || y > frameHeight) {
    return null;
  }

  return { x, y };
}

function mouseButtonOf(button: number): 'left' | 'middle' | 'right' {
  if (button === 1) {
    return 'middle';
  }

  return button === 2 ? 'right' : 'left';
}

/** Status banner shown above the cloud browser viewport in Web mode. */
function LivestreamBanner({ isControlled }: { isControlled: boolean }) {
  return (
    <div
      className={cn(
        'flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5 text-xs text-muted-foreground transition-colors duration-200',
        isControlled ? 'bg-primary/5' : 'bg-muted/40'
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="relative flex size-2 shrink-0">
          <span className={cn('absolute inline-flex size-full animate-ping rounded-full opacity-60', isControlled ? 'bg-primary' : 'bg-success')} />
          <span className={cn('relative inline-flex size-2 rounded-full transition-colors duration-200', isControlled ? 'bg-primary' : 'bg-success')} />
        </span>
        <span className="shrink-0 font-medium text-foreground">{isControlled ? browserCopy.pane.liveControl : browserCopy.pane.liveView}</span>
        <span className="truncate">{isControlled ? browserCopy.pane.liveControlNote : browserCopy.pane.liveViewNote}</span>
      </div>
    </div>
  );
}

/** Headless livestream viewport used in Web App mode: view-only by default, interactive once the user clicks Take over. */
function LivestreamSlot({ tabId, visible, title, isControlled }: { tabId: string; visible: boolean; title: string; isControlled: boolean }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const frame = browserFrames.value[tabId];

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const report = () => {
      if (!visible) {
        void browserApi.bounds(tabId, null);

        return;
      }

      const rect = container.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        void browserApi.bounds(tabId, { x: 0, y: 0, width: Math.round(rect.width), height: Math.round(rect.height) });
      }
    };

    report();
    const observer = new ResizeObserver(report);
    observer.observe(container);

    return () => {
      observer.disconnect();
      void browserApi.bounds(tabId, null);
    };
  }, [tabId, visible]);

  useEffect(() => {
    if (isControlled && visible) {
      containerRef.current?.focus();
    }
  }, [isControlled, visible]);

  const sendMouse = (type: 'mousePressed' | 'mouseReleased', event: ReactMouseEvent) => {
    if (!isControlled || !frame || !imageRef.current) {
      return;
    }

    const point = framePoint(event, imageRef.current, frame.width, frame.height);
    if (!point) {
      return;
    }

    containerRef.current?.focus();
    void browserApi.input(tabId, { kind: 'mouse', type, x: point.x, y: point.y, button: mouseButtonOf(event.button), clickCount: 1 });
  };

  const sendWheel = (event: ReactWheelEvent) => {
    if (!isControlled || !frame || !imageRef.current) {
      return;
    }

    const point = framePoint(event, imageRef.current, frame.width, frame.height);
    if (!point) {
      return;
    }

    event.preventDefault();
    void browserApi.input(tabId, { kind: 'wheel', x: point.x, y: point.y, deltaX: event.deltaX, deltaY: event.deltaY });
  };

  const sendKey = (type: 'keyDown' | 'keyUp', event: ReactKeyboardEvent) => {
    if (!isControlled) {
      return;
    }

    if (event.metaKey || event.ctrlKey) {
      return;
    }

    event.preventDefault();
    const text = type === 'keyDown' && event.key.length === 1 ? event.key : undefined;
    void browserApi.input(tabId, { kind: 'key', type, key: event.key, ...(text ? { text } : {}) });
  };

  return (
    <div
      ref={containerRef}
      tabIndex={isControlled ? 0 : -1}
      onMouseDown={(event) => sendMouse('mousePressed', event)}
      onMouseUp={(event) => sendMouse('mouseReleased', event)}
      onWheel={sendWheel}
      onKeyDown={(event) => sendKey('keyDown', event)}
      onKeyUp={(event) => sendKey('keyUp', event)}
      className={cn(
        'relative min-h-0 flex-1 overflow-hidden bg-background outline-none transition-shadow duration-200',
        isControlled ? 'cursor-auto focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/40' : 'cursor-default'
      )}
    >
      {frame ? (
        <img
          ref={imageRef}
          src={frame.dataUrl}
          alt={title}
          draggable={false}
          className="size-full select-none object-contain transition-opacity duration-200"
        />
      ) : (
        <div className="grid h-full place-items-center text-xs text-muted-foreground">{browserCopy.newTab}</div>
      )}
    </div>
  );
}

/** In Electron, the page is a native WebContentsView laid over this slot; in Web mode, renders a CDP livestream. */
function BrowserSlot(props: { tabId: string; visible: boolean; isOpened: boolean; title: string; isControlled: boolean }) {
  if (!supportsNativeCapture(props.tabId)) {
    return <LivestreamSlot tabId={props.tabId} visible={props.visible} title={props.title} isControlled={props.isControlled} />;
  }

  return <NativeBrowserSlot {...props} />;
}

function NativeBrowserSlot({ tabId, visible, isOpened, title }: { tabId: string; visible: boolean; isOpened: boolean; title: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const isSplit = (usePaneContext()?.paneCount ?? 1) > 1;
  const preview = browserPreviews.value[tabId];
  const [still, setStill] = useState<Still | null>(null);
  const [insets, setInsets] = useState<Insets>(NO_INSETS);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !window.pengy) {
      return;
    }

    const freeze = createResizeFreeze({
      capture: (size) => captureStill(tabId, size),
      bounds: (bounds) => browserApi.bounds(tabId, bounds),
      show: setStill,
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    });
    // Position changes (pane/sidebar animations) don't trigger ResizeObserver, so check per frame;
    // main is only messaged when something changed.
    let raf = 0;
    const tick = () => {
      const slot = el.getBoundingClientRect();
      // The pictures are laid where the page is, so they leave the dividers clear too.
      setInsets((current) => (sameInsets(current, insetsOf(slot, isSplit)) ? current : insetsOf(slot, isSplit)));
      freeze.tick({
        rect: pageRect(slot, isSplit),
        visible: visible && appPage.value === 'chat' && overlays.value === 0 && !menusOverNativeView.value[tabId] && !isThreadDragging.value,
        dragging: dragging.value || isThreadDragging.value,
        intent: resizeIntent.value
      });
      raf = requestAnimationFrame(tick);
    };

    tick();

    return () => {
      cancelAnimationFrame(raf);
      freeze.dispose();
    };
    // The page can only be placed once the main process has made it, so placing it is done again when it has.
  }, [visible, tabId, isOpened, isSplit]);

  return (
    <div ref={ref} className="relative flex-1 overflow-hidden">
      <div className="absolute overflow-hidden" style={{ left: insets.left, top: insets.top, right: insets.right, bottom: insets.bottom }}>
        {preview && <img src={preview} className="absolute inset-0 size-full object-fill" />}
        {still && (
          <>
            {/* Kept at the size it was taken and cropped by the slot, so the page never looks stretched. */}
            <img src={still.src} alt="" className="absolute left-0 top-0 max-w-none" style={{ width: still.width, height: still.height }} />
            <div
              className={cn(
                'absolute inset-0 flex flex-col items-center justify-center gap-2 bg-card/40 px-6 backdrop-blur-md transition-opacity duration-150 motion-reduce:transition-none',
                still.blurred ? 'opacity-100' : 'opacity-0'
              )}
            >
              <Globe size={20} className="text-muted-foreground" />
              <span className="max-w-full truncate text-xs text-muted-foreground">{title}</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

type PageInfo = (typeof browserInfo.value)[string] | undefined;

type NavAction = 'back' | 'forward' | 'reload' | 'stop';

function NavButtons({ pageInfo, onNav }: { pageInfo: PageInfo; onNav: (action: NavAction) => void }) {
  return (
    <>
      <Button variant="ghost" size="icon" disabled={!pageInfo?.canBack} onClick={() => onNav('back')} title={copy.common.back}>
        <ArrowLeft size={14} />
      </Button>
      <Button variant="ghost" size="icon" disabled={!pageInfo?.canForward} onClick={() => onNav('forward')} title={copy.app.forward}>
        <ArrowRight size={14} />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        onClick={() => onNav(pageInfo?.loading ? 'stop' : 'reload')}
        title={pageInfo?.loading ? copy.common.stop : browserCopy.pane.reload}
      >
        {pageInfo?.loading ? <X size={14} /> : <RotateCw size={13} />}
      </Button>
    </>
  );
}

function AddressBar({ url, onGo }: { url: string; onGo: (address: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null); // what the user is typing; null = show the page's address

  return (
    <label className="mx-1 flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-transparent bg-muted px-2.5 text-xs transition-colors focus-within:border-foreground/25 focus-within:bg-card dark:focus-within:border-highlight/20">
      <Lock size={11} className={cn('shrink-0', url.startsWith('https:') ? 'text-success' : 'text-muted-foreground')} />
      <input
        value={draft ?? url}
        placeholder={browserCopy.pane.address}
        spellCheck={false}
        className="min-w-0 flex-1 bg-transparent outline-none"
        onFocus={(e) => (e.target as HTMLInputElement).select()}
        onChange={(e) => setDraft((e.target as HTMLInputElement).value)}
        onBlur={() => setDraft(null)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            setDraft(null);
            onGo((e.target as HTMLInputElement).value);
          }

          if (e.key === 'Escape') {
            setDraft(null);
            (e.target as HTMLInputElement).blur();
          }
        }}
      />
    </label>
  );
}

function AskAreaButton({ isSelecting, hasPage, onStart, onCancel }: { isSelecting: boolean; hasPage: boolean; onStart: () => void; onCancel: () => void }) {
  const mode = usePaneThread()?.mode;
  const model = settings.value ? chatModelOf(settings.value, mode) : undefined;
  const canSee = seesImages(model, findModel(settings.value?.models ?? [], model)?.vision);
  const selectLabel = isSelecting ? browserCopy.pane.cancelSelection : browserCopy.pane.askArea;
  const label = canSee ? selectLabel : browserCopy.pane.noImages;
  const handleClick = () => {
    if (isSelecting) {
      onCancel();
    } else if (canSee && hasPage) {
      onStart();
    }
  };

  return (
    <Tip label={label} side="top">
      {/* aria-disabled rather than disabled, so the tooltip can still say why. */}
      <Button
        variant={isSelecting ? 'default' : 'ghost'}
        size="icon"
        aria-label={label}
        aria-pressed={isSelecting}
        aria-disabled={!canSee || !hasPage}
        className="aria-disabled:opacity-50"
        onClick={handleClick}
      >
        <SquareDashedMousePointer size={14} />
      </Button>
    </Tip>
  );
}

function ControlButton({ tabId, pageInfo }: { tabId: string; pageInfo: PageInfo }) {
  const isControlled = !!pageInfo?.controlled;
  const agentLabel = pageInfo?.busy ? browserCopy.pane.stopAgent : browserCopy.pane.takeOver;
  const label = isControlled ? browserCopy.pane.handBack : agentLabel;

  return (
    <Tip label={label} side="top">
      <Button
        variant={isControlled ? 'default' : 'ghost'}
        size="icon"
        aria-label={label}
        aria-pressed={isControlled}
        onClick={() => void browserApi.control(tabId, !isControlled)}
      >
        {!isControlled && pageInfo?.busy ? <CircleStop size={14} /> : <Hand size={14} />}
      </Button>
    </Tip>
  );
}

/** Selecting an area: `shot` is the screenshot being drawn on, else null. */
function useAreaSelection(tabId: string, url: string, thread: string | null, isLive: boolean) {
  const [shot, setShot] = useState<Shot | null>(null);
  const wanted = useRef(0); // bumped to drop a screenshot that arrives after the user moved on
  const endSelect = useCallback(() => {
    wanted.current++;
    setShot(null);
  }, []);
  useEffect(() => endSelect, [thread, tabId, isLive, endSelect]);
  // The overlay outlives `shot` while it animates out, and the native view waits for it.
  const overlay = useAnimatedPresence(!!shot);
  const lastShot = useRef<Shot | null>(null);
  if (shot) {
    lastShot.current = shot;
  }

  const startSelect = async () => {
    const mine = ++wanted.current;
    try {
      const png = await browserApi.screenshot(tabId);
      if (!png) {
        throw new Error(browserCopy.pane.noPage);
      }

      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      if (mine === wanted.current) {
        setShot({ id: mine, image, url });
      }
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    }
  };

  return { shot, lastShot, overlay, startSelect, endSelect };
}

/** In place of a page that another split pane on the same chat is showing: there is one page between them. */
function ShownElsewhere({ onShowHere }: { onShowHere: () => void }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background text-[13px] text-muted-foreground">
      <span>{browserCopy.pane.shownElsewhere}</span>
      <Button variant="outline" size="sm" onClick={onShowHere}>
        {browserCopy.pane.showHere}
      </Button>
    </div>
  );
}

/** Per-chat switcher between Cloud and Local browser for cloud chats on Desktop when Local Browser is enabled for that cloud. */
function BrowserTargetSwitch({ threadId, tabId, currentUrl }: { threadId: string; tabId: string; currentUrl: string }) {
  const placeId = placeOf(threadId);
  const place = placeId ? places.value.find((candidate) => candidate.id === placeId) : undefined;
  const isAllowed = Boolean(renderSurface() === 'electron' && place?.bridgeCapabilities?.includes('localBrowser'));
  const mode = threadBrowserMode.value[threadId] ?? (placeOf(tabId) === null ? 'local' : 'cloud');

  useEffect(() => {
    if (isAllowed) {
      void loadThreadBrowserMode(threadId);
    }
  }, [isAllowed, threadId]);

  if (!isAllowed) {
    return null;
  }

  const switchMode = async (next: 'cloud' | 'local') => {
    if (next === mode) {
      return;
    }

    await setThreadBrowserMode(threadId, next);
    const isTabLocal = placeOf(tabId) === null;
    if ((next === 'local') !== isTabLocal) {
      const nextTabId = newBrowserTabId(threadId);
      openTab(threadId, { kind: BROWSER_TAB, id: nextTabId, url: currentUrl || undefined });
      activateTab(threadId, `${BROWSER_TAB}:${nextTabId}`);
      if (!currentUrl) {
        closeBrowserView(tabId);
        closeTabEverywhere(threadId, `${BROWSER_TAB}:${tabId}`);
      }
    }
  };

  return (
    <div role="group" aria-label={browserCopy.pane.browserTarget} className="flex shrink-0 items-center rounded-md border bg-muted/50 p-0.5 text-[11px]">
      <Tip label={browserCopy.pane.cloudBrowserTip}>
        <button
          type="button"
          onClick={() => void switchMode('cloud')}
          className={cn(
            'rounded px-2 py-0.5 font-medium transition-colors duration-150',
            mode === 'cloud' ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
          )}
        >
          {browserCopy.pane.cloudBrowser}
        </button>
      </Tip>
      <Tip label={browserCopy.pane.localBrowserTip}>
        <button
          type="button"
          onClick={() => void switchMode('local')}
          className={cn(
            'rounded px-2 py-0.5 font-medium transition-colors duration-150',
            mode === 'local' ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
          )}
        >
          {browserCopy.pane.localBrowser}
        </button>
      </Tip>
    </div>
  );
}

/** One browser tab: address bar and navigation on top, the page below. The page is created on first show, from the saved address. */
export function BrowserTab({ tab, live }: { tab: ContribTab; live: boolean }) {
  const tabId = tab.id ?? '';
  const thread = usePaneThreadId();
  const pane = usePaneContext();
  // The same chat in two split panes has one page to show between them.
  const isPageHere = !pane || paneFor(thread) === pane.paneId;
  const pageInfo = browserInfo.value[tabId];
  const url = pageInfo?.url ?? tab.url ?? '';
  const [isOpened, setIsOpened] = useState(false);
  useEffect(() => {
    setIsOpened(false);
    if (thread) {
      void browserApi
        .open(thread, tabId, tab.url)
        .catch(() => {})
        .finally(() => setIsOpened(true));
    }
    // oxlint-disable-next-line react/exhaustive-deps -- `tab.url` only seeds the view; re-running on each navigation would reopen it
  }, [thread, tabId]);
  const { shot, lastShot, overlay, startSelect, endSelect } = useAreaSelection(tabId, url, thread, live);
  const go = (value: string) => {
    endSelect();
    if (value.trim()) {
      void navigateTab(tabId, value.trim());
    }
  };

  const nav = (action: 'back' | 'forward' | 'reload' | 'stop') => {
    endSelect();
    void browserApi.nav(tabId, action);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-1 border-b px-2 py-1.5">
        <NavButtons pageInfo={pageInfo} onNav={nav} />
        <AddressBar url={url} onGo={go} />
        {thread && <BrowserTargetSwitch threadId={thread} tabId={tabId} currentUrl={url} />}
        <AskAreaButton isSelecting={!!shot} hasPage={!!url} onStart={() => void startSelect()} onCancel={endSelect} />
        <ControlButton tabId={tabId} pageInfo={pageInfo} />
      </div>
      {!supportsNativeCapture(tabId) && <LivestreamBanner isControlled={Boolean(pageInfo?.controlled)} />}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {window.pengy ? (
          <BrowserSlot
            tabId={tabId}
            visible={live && !overlay.mounted && isPageHere}
            isOpened={isOpened}
            title={browserLabel({ url, title: pageInfo?.title ?? tab.title })}
            isControlled={Boolean(pageInfo?.controlled)}
          />
        ) : (
          <FakeBrowserPage />
        )}
        {!isPageHere && pane && <ShownElsewhere onShowHere={pane.focusPane} />}
        {overlay.mounted && thread && (
          <AreaAsk key={lastShot.current!.id} shot={lastShot.current!} threadId={thread} tabId={tabId} presence={overlay} onClose={endSelect} />
        )}
      </div>
    </div>
  );
}
