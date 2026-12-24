import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { EditorView } from 'prosemirror-view';
import { searchOpen, settingsOpen } from '@/state';
import {
  applyFindDecorations,
  clearFindDecorations,
  findMatchesInDoc,
  getSelectedSearchText,
  replaceAllMatches,
  replaceMatch,
  scrollToMatch,
  type DocMatch
} from '../doc-editor/find-replace';
import type { DocEditor } from './use-doc-content';
import type { DocLayout } from './use-doc-layout';
import { usePaneView } from '@/components/pane-view';
import { usePaneContext } from '@/pane-context';

interface Options {
  editor: DocEditor;
  layout: DocLayout;
  has: boolean;
  docId: number;
  tick: number;
  isReadOnly: boolean;
}

export type FindReplaceState = ReturnType<typeof useFindReplace>;

function matchShortcut(e: KeyboardEvent): 'find' | 'replace' | null {
  if (searchOpen.value || settingsOpen.value || e.shiftKey) {
    return null;
  }

  const isMod = e.metaKey || e.ctrlKey;
  if (isMod && !e.altKey && e.key.toLowerCase() === 'f') {
    return 'find';
  }

  const isMacReplace = e.metaKey && e.altKey && e.code === 'KeyF';
  const isWinReplace = e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'h';

  return isMacReplace || isWinReplace ? 'replace' : null;
}

function useFindShortcuts(
  has: boolean,
  isReadOnly: boolean,
  getView: () => EditorView | undefined,
  onPrefill: (selected: string) => void,
  onFocus: () => void
): void {
  // Every split pane's editor listens on the window, so only the focused one answers.
  const isFocused = usePaneContext()?.isFocused ?? true;

  const { docFindOpen, docReplaceExpanded } = usePaneView();

  useEffect(() => {
    if (!has || !isFocused) {
      return;
    }

    const onKeyDown = (e: KeyboardEvent) => {
      const action = matchShortcut(e);
      if (!action) {
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      const view = getView();
      const selected = view ? getSelectedSearchText(view) : '';
      if (selected) {
        onPrefill(selected);
      }

      docFindOpen.value = true;
      if (action === 'replace' && !isReadOnly) {
        docReplaceExpanded.value = true;
      }

      onFocus();
    };

    window.addEventListener('keydown', onKeyDown, true);

    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [docFindOpen, docReplaceExpanded, has, isFocused, isReadOnly, getView, onPrefill, onFocus]);
}

interface SearchCriteria {
  has: boolean;
  query: string;
  isCaseSensitive: boolean;
  isWholeWord: boolean;
  docId: number;
  tick: number;
}

function useMatchEngine(editor: DocEditor, layout: DocLayout, criteria: SearchCriteria) {
  const { docFindOpen } = usePaneView();
  const { has, query, isCaseSensitive, isWholeWord, docId, tick } = criteria;
  const [matches, setMatches] = useState<DocMatch[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [docRevision, setDocRevision] = useState(0);
  const changeTimer = useRef<number | undefined>(undefined);
  const matchesRef = useRef<DocMatch[]>([]);
  const activeIndexRef = useRef(0);
  matchesRef.current = matches;
  activeIndexRef.current = activeIndex;

  const getView = useCallback(() => editor.prosemirrorView, [editor]);

  const recompute = useCallback(
    (shouldScroll: boolean, preferredIndex?: number) => {
      const view = getView();
      if (!view) {
        return;
      }

      if (!docFindOpen.value) {
        clearFindDecorations(view);

        return;
      }

      if (!has || !query) {
        clearFindDecorations(view);
        setMatches([]);
        setActiveIndex(0);

        return;
      }

      const found = findMatchesInDoc(view.state.doc, query, { isCaseSensitive, isWholeWord });
      const nextIndex = found.length === 0 ? 0 : Math.min(preferredIndex ?? activeIndexRef.current, found.length - 1);
      setMatches(found);
      setActiveIndex(nextIndex);
      applyFindDecorations(view, found, nextIndex);
      if (shouldScroll && found[nextIndex]) {
        scrollToMatch(view, layout.scroller.current, found[nextIndex]);
      }
    },
    [docFindOpen, getView, has, query, isCaseSensitive, isWholeWord, layout.scroller]
  );

  useEffect(() => {
    recompute(false);
    // oxlint-disable-next-line react/exhaustive-deps -- docFindOpen.value is a Preact signal tracked as a dependency
  }, [docFindOpen.value, has, query, isCaseSensitive, isWholeWord, docId, tick, docRevision, recompute]);

  useEffect(() => {
    return () => {
      clearTimeout(changeTimer.current);
      const view = getView();
      if (view) {
        clearFindDecorations(view);
      }
    };
  }, [getView]);

  const notifyChange = useCallback(() => {
    if (!docFindOpen.value) {
      return;
    }

    clearTimeout(changeTimer.current);
    changeTimer.current = window.setTimeout(() => setDocRevision((value) => value + 1), 120);
  }, [docFindOpen]);

  const goToMatch = useCallback(
    (nextIndex: number) => {
      const view = getView();
      const currentMatches = matchesRef.current;
      if (!view || !currentMatches.length) {
        return;
      }

      const wrapped = ((nextIndex % currentMatches.length) + currentMatches.length) % currentMatches.length;
      setActiveIndex(wrapped);
      applyFindDecorations(view, currentMatches, wrapped);
      scrollToMatch(view, layout.scroller.current, currentMatches[wrapped]);
    },
    [getView, layout.scroller]
  );

  return { getView, matches, activeIndex, matchesRef, activeIndexRef, recompute, notifyChange, goToMatch };
}

/** There is nothing to replace in a document that cannot be edited. */
function useCloseReplaceWhenReadOnly(isReadOnly: boolean) {
  const { docReplaceExpanded } = usePaneView();

  useEffect(() => {
    if (isReadOnly && docReplaceExpanded.value) {
      docReplaceExpanded.value = false;
    }
  }, [isReadOnly, docReplaceExpanded]);
}

/** Manages find-and-replace state, keyboard shortcuts, and ProseMirror highlight decorations for a Doc body. */
export function useFindReplace({ editor, layout, has, docId, tick, isReadOnly }: Options) {
  const { docFindOpen, docReplaceExpanded } = usePaneView();
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [isCaseSensitive, setIsCaseSensitive] = useState(false);
  const [isWholeWord, setIsWholeWord] = useState(false);
  const [focusTick, setFocusTick] = useState(0);
  const engine = useMatchEngine(editor, layout, { has, query, isCaseSensitive, isWholeWord, docId, tick });
  const bumpFocus = useCallback(() => setFocusTick((value) => value + 1), []);

  useCloseReplaceWhenReadOnly(isReadOnly);

  useFindShortcuts(has, isReadOnly, engine.getView, setQuery, bumpFocus);

  const close = useCallback(() => {
    docFindOpen.value = false;
    const view = engine.getView();
    if (view) {
      clearFindDecorations(view);
      view.focus();
    }
  }, [engine.getView, docFindOpen]);

  const replaceCurrent = useCallback(() => {
    const view = engine.getView();
    const target = engine.matchesRef.current[engine.activeIndexRef.current];
    if (isReadOnly || !view?.editable || !target) {
      return;
    }

    if (replaceMatch(view, target, replacement)) {
      engine.recompute(true, engine.activeIndexRef.current);
    }
  }, [engine, isReadOnly, replacement]);

  const replaceAll = useCallback(() => {
    const view = engine.getView();
    const currentMatches = engine.matchesRef.current;
    if (isReadOnly || !view?.editable || !currentMatches.length) {
      return;
    }

    if (replaceAllMatches(view, currentMatches, replacement) > 0) {
      engine.recompute(false, 0);
    }
  }, [engine, isReadOnly, replacement]);

  const toggleReplace = useCallback(() => {
    if (!isReadOnly) {
      docReplaceExpanded.value = !docReplaceExpanded.value;
    }
  }, [isReadOnly, docReplaceExpanded]);

  return {
    isOpen: docFindOpen.value && has,
    isReadOnly,
    isReplaceExpanded: docReplaceExpanded.value && !isReadOnly,
    query,
    setQuery,
    replacement,
    setReplacement,
    isCaseSensitive,
    toggleCaseSensitive: () => setIsCaseSensitive((value) => !value),
    isWholeWord,
    toggleWholeWord: () => setIsWholeWord((value) => !value),
    matchCount: engine.matches.length,
    activeIndex: engine.activeIndex,
    focusTick,
    notifyChange: engine.notifyChange,
    close,
    goToNext: () => engine.goToMatch(engine.activeIndexRef.current + 1),
    goToPrevious: () => engine.goToMatch(engine.activeIndexRef.current - 1),
    replaceCurrent,
    replaceAll,
    toggleReplace
  };
}
