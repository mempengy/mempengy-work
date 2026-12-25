import { createContext } from 'preact';
import { useCallback, useContext } from 'preact/hooks';
import { signal, type Signal } from '@preact/signals';
import { keepPerPane } from '@/state/pane-workspace';
import { createCommentsStore } from './comments/store';

/**
 * What is open in one split pane's right pane: its comments, find bar, history menus and outline. Each split pane has its own, so
 * opening something in one says nothing about the other.
 */
export function createPaneView(paneId: string) {
  const view = {
    paneId,
    /** The split pane's element, so that what reads an editor back from the page reads its own. */
    dom: { current: null as HTMLDivElement | null },
    /** What was pressed to focus the pane, until the box has decided whether to take the cursor. */
    focusedBy: { current: null as EventTarget | null },
    comments: createCommentsStore(paneId),
    /** What a feature's editors keep for this pane, by the key it chose: see `usePaneFeature`. */
    features: new Map<string, unknown>(),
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
  if (paneId) {
    views.set(paneId, view);
    giveView(view, givenViews.get(paneId));
    givenViews.delete(paneId);
  }

  return view;
}

type ViewState = Record<string, boolean | number | null>;

/** What a moved pane keeps of its view: whether its comments, find bar and outline are open, and the comment opened. */
const keptOf = (view: PaneView): Record<string, Signal<boolean> | Signal<number | null>> => ({
  commentsOpen: view.comments.commentsOpen,
  commentsHidden: view.comments.commentsHidden,
  selectedComment: view.comments.selectedComment,
  docFindOpen: view.docFindOpen,
  docReplaceExpanded: view.docReplaceExpanded,
  outlineOpen: view.outlineOpen,
  outlineHidden: view.outlineHidden
});

function giveView(view: PaneView, given: ViewState | undefined) {
  const kept = keptOf(view);
  for (const [name, value] of Object.entries(given ?? {})) {
    const isFlag = typeof kept[name]?.peek() === 'boolean';
    if (kept[name] && (isFlag ? typeof value === 'boolean' : value === null || typeof value === 'number')) {
      (kept[name] as Signal<boolean | number | null>).value = value;
    }
  }
}

/** The view of each pane drawn now, and what a pane about to be drawn is given. */
const views = new Map<string, PaneView>();
const givenViews = new Map<string, ViewState>();

keepPerPane('view', {
  read: (paneId) => {
    const view = views.get(paneId);

    return view ? Object.fromEntries(Object.entries(keptOf(view)).map(([name, kept]) => [name, kept.peek()])) : undefined;
  },
  write: (paneId, saved) => {
    if (!saved || typeof saved !== 'object') {
      return;
    }

    const view = views.get(paneId);
    if (view) {
      giveView(view, saved as ViewState); // a pane dropped onto another takes its place
    } else {
      givenViews.set(paneId, saved as ViewState);
    }
  }
});

/** Lets go of a pane's view once it is closed. */
export const forgetPaneView = (paneId: string) => void views.delete(paneId);

export type PaneView = ReturnType<typeof createPaneView>;

export const PaneViewContext = createContext<PaneView>(createPaneView(''));

export const usePaneView = () => useContext(PaneViewContext);
export const useCommentsStore = () => useContext(PaneViewContext).comments;

/** State a feature's editors share within one split pane: made once on first use, then the same one for the pane's life. */
export function usePaneFeature<State>(key: string, create: () => State): State {
  const { features } = useContext(PaneViewContext);
  if (!features.has(key)) {
    features.set(key, create());
  }

  return features.get(key) as State;
}

/** Where to look for what this pane's editors drew. */
export function usePaneDom() {
  const view = useContext(PaneViewContext);

  return useCallback((): ParentNode => view.dom.current ?? document, [view]);
}
