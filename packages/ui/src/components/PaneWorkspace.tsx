import { renderSurface } from '../surface';
import { DockviewReact, type DockviewApi, type DockviewDidDropEvent, type DockviewReadyEvent, type IDockviewPanelProps } from 'dockview-react';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react';
import { ensureLoaded } from '@/agent';
import { api } from '@/api';
import { cloudErrorContext } from '../state/library';
import { adoptPaneState, isPaneFullWidth, isPaneShown, rightPaneWidthOf, setPane, setPaneFullWidth, setRightPaneWidth, sidebarOpen } from '@/layout';
import { adoptTabs } from '@/tabs';
import { PaneContext, type PaneContextValue } from '@/pane-context';
import { activeId, appPage, enterPane, notifyError, setActiveThread, startNewChat } from '@/state';
import {
  closePaneById,
  createPaneId,
  currentWindowId,
  dockviewApi,
  focusedPaneId,
  getBootOptions,
  isThreadDragging,
  openPanes,
  restorePanes,
  setPanelThread,
  syncOpenPanes,
  topLeftPaneId,
  writePaneState
} from '@/state/pane-workspace';
import {
  isPaneDragEvent,
  PANE_DRAG_MIME,
  parsePaneDrag,
  resolveDropAction,
  shouldCloseSourcePane,
  toSplitDirection,
  type PaneDropPosition
} from '@mempengy/shared/pane-drag';
import { cn } from '@/lib/utils';
import { Chat } from './Chat';
import { RightPane } from './RightPane';
import { createPaneView, forgetPaneView, PaneViewContext } from './pane-view';

interface ConversationPanelParams {
  threadId: string | null;
}

interface WorkspaceExtras {
  dark: boolean;
  containerNarrow: boolean;
}

/**
 * What every pane takes from the window. It is a context because Dockview draws a panel once: a prop given then would keep its
 * first value, and a window opened narrow would go on being treated as narrow after it was widened.
 */
const WorkspaceExtrasContext = createContext<WorkspaceExtras>({ dark: false, containerNarrow: false });

function findTopLeftPaneId(dvApi: DockviewApi, host: HTMLElement | null): string | null {
  if (dvApi.panels.length === 0) {
    return null;
  }

  if (dvApi.panels.length === 1) {
    return dvApi.panels[0].id;
  }

  const hostRect = host?.getBoundingClientRect();
  let bestId: string | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const panel of dvApi.panels) {
    const el = panel.group?.element;
    if (!el) {
      continue;
    }

    const rect = el.getBoundingClientRect();
    const dx = hostRect ? rect.left - hostRect.left : rect.left;
    const dy = hostRect ? rect.top - hostRect.top : rect.top;
    const score = Math.max(0, dy) * 10000 + Math.max(0, dx);
    if (score < bestScore) {
      bestScore = score;
      bestId = panel.id;
    }
  }

  return bestId ?? dvApi.panels[0].id;
}

function ConversationPanel(props: IDockviewPanelProps<ConversationPanelParams>) {
  const { api: panelApi, params } = props;
  const extras = useContext(WorkspaceExtrasContext);
  const threadId = params?.threadId ?? null;
  const rightPaneOpen = isPaneShown(threadId, panelApi.id);
  const rightPaneWidth = rightPaneWidthOf(panelApi.id);
  const rightPaneFullWidth = isPaneFullWidth(threadId, panelApi.id);
  const [paneWidth, setPaneWidth] = useState(panelApi.width || 900);

  useEffect(() => {
    const disposable = panelApi.onDidDimensionsChange((event) => {
      if (event.width > 0) {
        setPaneWidth(event.width);
      }
    });

    return () => disposable.dispose();
  }, [panelApi]);

  useEffect(() => {
    if (threadId) {
      const load = () => {
        ensureLoaded(threadId).catch((e) => notifyError(e, { isPassive: true, ...cloudErrorContext(threadId), retry: load }));
      };

      load();
    }
  }, [threadId]);

  useLayoutEffect(() => {
    if (!threadId) {
      startNewChat(panelApi.id);
    }

    adoptPaneState(panelApi.id, threadId);
    adoptTabs(panelApi.id, threadId);
  }, [threadId, panelApi.id]);

  const handleSetRightPaneWidth = useCallback((width: number) => setRightPaneWidth(panelApi.id, width), [panelApi.id]);

  const setRightPaneOpen = useCallback((isOpen: boolean) => setPane(threadId, isOpen, panelApi.id), [threadId, panelApi.id]);
  const handleSetRightPaneFullWidth = useCallback((isFull: boolean) => setPaneFullWidth(threadId, isFull, panelApi.id), [threadId, panelApi.id]);

  const view = useMemo(() => createPaneView(panelApi.id), [panelApi.id]);
  useLayoutEffect(() => void (view.comments.threadId.value = threadId), [view, threadId]);
  useEffect(() => view.comments.watchTab(), [view]);
  useEffect(() => view.comments.listenToOtherPanes(), [view]);
  useEffect(() => () => forgetPaneView(view.paneId), [view]);

  const handleSetThreadId = useCallback(
    (nextThreadId: string | null) => {
      panelApi.updateParameters({ threadId: nextThreadId });
      syncOpenPanes(dockviewApi.value);
    },
    [panelApi]
  );

  const handleFocusPane = useCallback(
    (e?: SyntheticEvent) => {
      if (!panelApi.isActive) {
        view.focusedBy.current = e?.target ?? null;
        panelApi.setActive();
      }
    },
    [panelApi, view]
  );

  const handleClosePane = useCallback(() => {
    closePaneById(panelApi.id);
  }, [panelApi.id]);

  const paneCount = openPanes.value.length || 1;
  const activePanelId = focusedPaneId.value;
  const topLeftId = topLeftPaneId.value;
  // Behind another page of the app no pane is in use, so none takes the keys.
  const isFocused = appPage.value === 'chat' && (paneCount <= 1 || activePanelId === panelApi.id);
  const isTopLeft = paneCount <= 1 || topLeftId === panelApi.id;
  const isNarrowPane = paneWidth < 620 || extras.containerNarrow;
  const isFullWidth = rightPaneOpen && rightPaneFullWidth;

  const contextValue = useMemo<PaneContextValue>(
    () => ({
      paneId: panelApi.id,
      threadId,
      isFocused,
      isTopLeft,
      paneCount,
      paneWidth,
      rightPaneOpen,
      rightPaneWidth,
      rightPaneFullWidth,
      setRightPaneOpen,
      setRightPaneWidth: handleSetRightPaneWidth,
      setRightPaneFullWidth: handleSetRightPaneFullWidth,
      setThreadId: handleSetThreadId,
      focusPane: handleFocusPane,
      closePane: handleClosePane
    }),
    [
      panelApi.id,
      threadId,
      isFocused,
      isTopLeft,
      paneCount,
      paneWidth,
      rightPaneOpen,
      rightPaneWidth,
      rightPaneFullWidth,
      setRightPaneOpen,
      handleSetRightPaneWidth,
      handleSetRightPaneFullWidth,
      handleSetThreadId,
      handleFocusPane,
      handleClosePane
    ]
  );

  return (
    <PaneContext.Provider value={contextValue}>
      <PaneViewContext.Provider value={view}>
        <div
          ref={view.dom}
          data-pane={panelApi.id}
          className="relative flex h-full w-full min-w-0 overflow-hidden bg-background"
          onPointerDownCapture={handleFocusPane}
        >
          <div
            className={cn(
              'relative flex h-full w-full min-w-0 overflow-hidden transition-opacity duration-200 ease-[var(--ease)] motion-reduce:transition-none',
              paneCount > 1 && !isFocused && 'opacity-[0.62]'
            )}
          >
            {isNarrowPane && rightPaneOpen && !isFullWidth && (
              <div className="enter-soft absolute inset-0 z-30 bg-scrim/25" onClick={() => setRightPaneOpen(false)} />
            )}
            <Chat
              sidebarOpen={sidebarOpen.value && isTopLeft && !extras.containerNarrow && !isFullWidth}
              paneOpen={rightPaneOpen && !isNarrowPane}
              obscured={isFullWidth}
              isCovered={isNarrowPane && rightPaneOpen}
            />
            <RightPane open={rightPaneOpen} dark={extras.dark} />
          </div>
        </div>
      </PaneViewContext.Provider>
    </PaneContext.Provider>
  );
}

const PANEL_COMPONENTS = { conversation: ConversationPanel };

/** Closes the pane that was dragged here from this window, or from another window of the desktop app. A browser cannot reach its other tabs. */
function closeMovedPane(sourceWindowId: number, sourcePaneId: string) {
  if (sourceWindowId === currentWindowId.value) {
    closePaneById(sourcePaneId);
  } else if (renderSurface() === 'electron') {
    void api.windows.paneMovedOut(sourceWindowId, sourcePaneId);
  }
}

export function PaneWorkspace({ dark, narrow }: { dark: boolean; narrow: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const extras = useMemo(() => ({ dark, containerNarrow: narrow }), [dark, narrow]);

  /** While the panes of before a reload come back one by one, the list waits for all of them, so nothing kept for the rest is let go. */
  const isRestoring = useRef(false);
  const syncLayout = useCallback((dvApi: DockviewApi | null) => {
    if (isRestoring.current) {
      return;
    }

    syncOpenPanes(dvApi);
    topLeftPaneId.value = dvApi ? findTopLeftPaneId(dvApi, hostRef.current) : null;
  }, []);

  useEffect(() => {
    const offClose = window.pengy?.on('pane:close', ({ paneId }) => {
      const dvApi = dockviewApi.value;
      if (!dvApi) {
        return;
      }

      if (dvApi.panels.length <= 1) {
        // Last pane of this window was dragged into another window or torn out.
        void api.windows.close();

        return;
      }

      closePaneById(paneId);
      syncLayout(dvApi);
    });

    const offDrag = window.pengy?.on('drag:active', (isActive) => {
      isThreadDragging.value = isActive;
    });

    return () => {
      offClose?.();
      offDrag?.();
    };
  }, [syncLayout]);

  const handleDrop = useCallback(
    (event: DockviewDidDropEvent) => {
      if (!('dataTransfer' in event.nativeEvent)) {
        return;
      }

      const raw = event.nativeEvent.dataTransfer?.getData(PANE_DRAG_MIME);
      const payload = parsePaneDrag(raw);
      const dvApi = dockviewApi.value;
      if (!payload || !dvApi) {
        return;
      }

      const targetPanel = event.group?.activePanel ?? dvApi.activePanel ?? dvApi.panels[0];
      const position = (event.position ?? 'center') as PaneDropPosition;
      const action = targetPanel ? resolveDropAction(payload, currentWindowId.value, targetPanel.id, position) : 'split';
      if (action === 'noop') {
        return;
      }

      if (action === 'replace' && targetPanel) {
        writePaneState(targetPanel.id, payload.paneState);
        setPanelThread(targetPanel, payload.threadId);
        targetPanel.api.setActive();
      } else {
        const direction = toSplitDirection(position) ?? 'right';
        const added = dvApi.addPanel({
          id: createPaneId(),
          component: 'conversation',
          params: { threadId: payload.threadId },
          position: targetPanel?.group ? { referenceGroup: targetPanel.group, direction } : undefined
        });
        // A moved or copied pane keeps what it had: its tabs, history, picks for a new chat and the like.
        writePaneState(added.id, payload.paneState);
        added.api.setActive();
      }

      const isCopy = Boolean(event.nativeEvent.altKey || payload.isCopy);
      if (shouldCloseSourcePane(payload, isCopy) && payload.sourcePaneId) {
        closeMovedPane(payload.sourceWindowId, payload.sourcePaneId);
      }

      syncLayout(dvApi);
    },
    [syncLayout]
  );

  const handleReady = useCallback(
    (event: DockviewReadyEvent) => {
      const dvApi = event.api;
      dockviewApi.value = dvApi;

      const hideGroupHeader = (group: { header: { hidden: boolean } }) => {
        group.header.hidden = true;
      };

      for (const group of dvApi.groups) {
        hideGroupHeader(group);
      }

      dvApi.onDidAddGroup((group) => {
        hideGroupHeader(group);
        syncLayout(dvApi);
      });
      dvApi.onDidRemoveGroup(() => syncLayout(dvApi));
      dvApi.onDidLayoutChange(() => syncLayout(dvApi));
      dvApi.onUnhandledDragOver((dragEvent) => {
        if (isPaneDragEvent(dragEvent.nativeEvent)) {
          dragEvent.accept();
        }
      });

      const focusedThreadId = () => (dvApi.activePanel?.params as ConversationPanelParams | undefined)?.threadId ?? null;
      isRestoring.current = true;
      const isRestored = restorePanes(dvApi);
      isRestoring.current = false;
      if (isRestored) {
        setActiveThread(focusedThreadId());
      } else {
        const initialPaneId = createPaneId();
        // A window torn out of a pane starts with what that pane had.
        writePaneState(initialPaneId, getBootOptions().paneState);
        const initialPanel = dvApi.addPanel({
          id: initialPaneId,
          component: 'conversation',
          params: { threadId: activeId.value }
        });
        initialPanel.api.setActive();
      }

      syncLayout(dvApi);
      // Listened to only now: the panes above are where the window starts, not somewhere the user went.
      dvApi.onDidActivePanelChange(() => {
        syncLayout(dvApi);
        if (dvApi.activePanel) {
          void enterPane(focusedThreadId());
        }
      });
    },
    [syncLayout]
  );

  return (
    <div ref={hostRef} className="pengy-dockview relative min-w-0 flex-1 overflow-hidden">
      <WorkspaceExtrasContext.Provider value={extras}>
        <DockviewReact className="h-full w-full" components={PANEL_COMPONENTS} onReady={handleReady} onDidDrop={handleDrop} disableFloatingGroups />
      </WorkspaceExtrasContext.Provider>
    </div>
  );
}
