import { DockviewReact, type DockviewApi, type DockviewDidDropEvent, type DockviewReadyEvent, type IDockviewPanelProps } from 'dockview-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ensureLoaded } from '@/agent';
import { api } from '@/api';
import { ipcErrorMessage } from '@/lib/errors';
import { PANE, sidebarOpen } from '@/layout';
import { PaneContext, type PaneContextValue } from '@/pane-context';
import { activeId, notice, setActiveThread } from '@/state';
import { closePaneById, createPaneId, currentWindowId, dockviewApi, isThreadDragging, openPanes, setPanelThread, syncOpenPanes } from '@/state/pane-workspace';
import {
  isPaneDragEvent,
  PANE_DRAG_MIME,
  parsePaneDrag,
  resolveDropAction,
  shouldCloseSourcePane,
  toSplitDirection,
  type PaneDropPosition
} from '../../../shared/pane-drag';
import { Chat } from './Chat';
import { RightPane } from './RightPane';

interface ConversationPanelParams {
  threadId: string | null;
}

interface WorkspaceExtras {
  dark: boolean;
  topLeftPaneId: string | null;
  focusedPaneId: string | null;
  paneCount: number;
  containerNarrow: boolean;
}

const PANE_OPEN_KEY = (threadId: string) => `pengy.pane.${threadId}`;

function readRememberedPaneOpen(threadId: string | null): boolean {
  if (!threadId) {
    return false;
  }

  try {
    return localStorage.getItem(PANE_OPEN_KEY(threadId)) === '1';
  } catch {
    return false;
  }
}

function saveRememberedPaneOpen(threadId: string | null, isOpen: boolean) {
  if (!threadId) {
    return;
  }

  try {
    localStorage.setItem(PANE_OPEN_KEY(threadId), isOpen ? '1' : '0');
  } catch {
    /* ignore storage errors */
  }
}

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

function ConversationPanel(props: IDockviewPanelProps<ConversationPanelParams> & { extras: WorkspaceExtras }) {
  const { api: panelApi, params, extras } = props;
  const threadId = params?.threadId ?? null;
  const lastThreadRef = useRef<string | null>(threadId);
  const [rightPaneOpen, setRightPaneOpenState] = useState(() => readRememberedPaneOpen(threadId));
  const [rightPaneWidth, setRightPaneWidth] = useState(PANE.def);
  const [rightPaneFullWidth, setRightPaneFullWidth] = useState(false);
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
    if (lastThreadRef.current !== threadId) {
      lastThreadRef.current = threadId;
      const remembered = readRememberedPaneOpen(threadId);
      setRightPaneOpenState(remembered);
      if (!remembered) {
        setRightPaneFullWidth(false);
      }
    }

    if (threadId) {
      ensureLoaded(threadId).catch((e) => (notice.value = ipcErrorMessage(e)));
    }
  }, [threadId]);

  const setRightPaneOpen = useCallback(
    (isOpen: boolean) => {
      setRightPaneOpenState(isOpen);
      if (!isOpen) {
        setRightPaneFullWidth(false);
      }

      saveRememberedPaneOpen(threadId, isOpen);
    },
    [threadId]
  );

  const handleSetRightPaneFullWidth = useCallback(
    (isFull: boolean) => {
      setRightPaneFullWidth(isFull);
      if (isFull) {
        setRightPaneOpen(true);
      }
    },
    [setRightPaneOpen]
  );

  const handleSetThreadId = useCallback(
    (nextThreadId: string | null) => {
      panelApi.updateParameters({ threadId: nextThreadId });
      syncOpenPanes(dockviewApi.value);
    },
    [panelApi]
  );

  const handleFocusPane = useCallback(() => {
    if (!panelApi.isActive) {
      panelApi.setActive();
    }
  }, [panelApi]);

  const handleClosePane = useCallback(() => {
    closePaneById(panelApi.id);
  }, [panelApi.id]);

  const isFocused = extras.focusedPaneId === panelApi.id || extras.paneCount <= 1;
  const isTopLeft = extras.topLeftPaneId === panelApi.id || extras.paneCount <= 1;
  const isNarrowPane = paneWidth < 620 || extras.containerNarrow;
  const isFullWidth = rightPaneOpen && rightPaneFullWidth;

  const contextValue = useMemo<PaneContextValue>(
    () => ({
      paneId: panelApi.id,
      threadId,
      isFocused,
      isTopLeft,
      paneCount: extras.paneCount,
      paneWidth,
      rightPaneOpen,
      rightPaneWidth,
      rightPaneFullWidth,
      setRightPaneOpen,
      setRightPaneWidth,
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
      extras.paneCount,
      paneWidth,
      rightPaneOpen,
      rightPaneWidth,
      rightPaneFullWidth,
      setRightPaneOpen,
      handleSetRightPaneFullWidth,
      handleSetThreadId,
      handleFocusPane,
      handleClosePane
    ]
  );

  return (
    <PaneContext.Provider value={contextValue}>
      <div class="relative flex h-full w-full min-w-0 overflow-hidden bg-background" onPointerDown={handleFocusPane}>
        {isNarrowPane && rightPaneOpen && !isFullWidth && <div class="enter-soft absolute inset-0 z-30 bg-scrim/25" onClick={() => setRightPaneOpen(false)} />}
        <Chat
          sidebarOpen={sidebarOpen.value && isTopLeft && !extras.containerNarrow && !isFullWidth}
          paneOpen={rightPaneOpen && !isNarrowPane}
          obscured={isFullWidth}
        />
        <RightPane open={rightPaneOpen} dark={extras.dark} />
      </div>
    </PaneContext.Provider>
  );
}

export function PaneWorkspace({ dark, narrow }: { dark: boolean; narrow: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const extrasRef = useRef<WorkspaceExtras>({
    dark,
    topLeftPaneId: null,
    focusedPaneId: null,
    paneCount: 1,
    containerNarrow: narrow
  });
  const [layoutTick, setLayoutTick] = useState(0);
  const bumpLayout = useCallback(() => setLayoutTick((tick) => tick + 1), []);

  const currentApi = dockviewApi.value;
  const topLeftPaneId = useMemo(() => (currentApi ? findTopLeftPaneId(currentApi, hostRef.current) : null), [currentApi, layoutTick]);
  const focusedPaneId = currentApi?.activePanel?.id ?? null;
  const paneCount = openPanes.value.length || 1;

  extrasRef.current = { dark, topLeftPaneId, focusedPaneId, paneCount, containerNarrow: narrow };

  const components = useMemo(
    () => ({
      conversation: (panelProps: IDockviewPanelProps<ConversationPanelParams>) => <ConversationPanel {...panelProps} extras={extrasRef.current} />
    }),
    // Re-registering components would remount Dockview panels; extras are read via ref and re-rendered via layoutTick.
    // oxlint-disable-next-line react/exhaustive-deps
    []
  );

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
      bumpLayout();
    });

    const offDrag = window.pengy?.on('drag:active', (isActive) => {
      isThreadDragging.value = isActive;
    });

    return () => {
      offClose?.();
      offDrag?.();
    };
  }, [bumpLayout]);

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
        added.api.setActive();
      }

      const isCopy = Boolean(event.nativeEvent.altKey || payload.isCopy);
      if (shouldCloseSourcePane(payload, isCopy) && payload.sourcePaneId) {
        if (payload.sourceWindowId === currentWindowId.value) {
          closePaneById(payload.sourcePaneId);
        } else {
          void api.windows.paneMovedOut(payload.sourceWindowId, payload.sourcePaneId);
        }
      }

      syncOpenPanes(dvApi);
      bumpLayout();
    },
    [bumpLayout]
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
        bumpLayout();
      });
      dvApi.onDidRemoveGroup(() => bumpLayout());
      dvApi.onDidLayoutChange(() => {
        syncOpenPanes(dvApi);
        bumpLayout();
      });
      dvApi.onDidActivePanelChange(() => {
        syncOpenPanes(dvApi);
        const nextThreadId = (dvApi.activePanel?.params as ConversationPanelParams | undefined)?.threadId ?? null;
        if (activeId.value !== nextThreadId) {
          setActiveThread(nextThreadId);
        }

        bumpLayout();
      });
      dvApi.onUnhandledDragOver((dragEvent) => {
        if (isPaneDragEvent(dragEvent.nativeEvent)) {
          dragEvent.accept();
        }
      });

      const initialPanel = dvApi.addPanel({
        id: createPaneId(),
        component: 'conversation',
        params: { threadId: activeId.value }
      });
      initialPanel.api.setActive();
      syncOpenPanes(dvApi);
      bumpLayout();
    },
    [bumpLayout]
  );

  return (
    <div ref={hostRef} class="pengy-dockview relative min-w-0 flex-1 overflow-hidden">
      <DockviewReact className="h-full w-full" components={components} onReady={handleReady} onDidDrop={handleDrop} disableFloatingGroups />
    </div>
  );
}
