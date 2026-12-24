import { createContext } from 'preact';
import { useCallback, useContext } from 'preact/hooks';
import { signal } from '@preact/signals';
import { createCommentsStore } from './comments/store';
import { createPinState } from './office/pin-state';

/**
 * What is open in one split pane's right pane: its comments, find bar, history menus and outline. Each split pane has its own, so
 * opening something in one says nothing about the other.
 */
export function createPaneView(paneId: string) {
  return {
    paneId,
    /** The split pane's element, so that what reads an editor back from the page reads its own. */
    dom: { current: null as HTMLDivElement | null },
    /** What was pressed to focus the pane, until the box has decided whether to take the cursor. */
    focusedBy: { current: null as EventTarget | null },
    comments: createCommentsStore(paneId),
    pins: createPinState(),
    historyOpen: signal(false),
    docFindOpen: signal(false),
    docReplaceExpanded: signal(false),
    flowHistoryOpen: signal(false),
    htmlHistoryOpen: signal(false),
    a2uiHistoryOpen: signal(false),
    /** The open document's list of headings: whether there is one to show, and whether the pane is wide enough to keep it beside the text. */
    outlineListed: signal(false),
    outlineRail: signal(false),
    /** Narrow pane: the list is open over the text. Wide pane: the user has put it away. */
    outlineOpen: signal(false),
    outlineHidden: signal(false)
  };
}

export type PaneView = ReturnType<typeof createPaneView>;

export const PaneViewContext = createContext<PaneView>(createPaneView(''));

export const usePaneView = () => useContext(PaneViewContext);
export const useCommentsStore = () => useContext(PaneViewContext).comments;
export const usePinState = () => useContext(PaneViewContext).pins;

/** Where to look for what this pane's editors drew. */
export function usePaneDom() {
  const view = useContext(PaneViewContext);

  return useCallback((): ParentNode => view.dom.current ?? document, [view]);
}
