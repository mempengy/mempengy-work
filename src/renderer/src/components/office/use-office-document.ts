import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '@/api';
import { onFlushEditors, setOfficeAnswer } from '../editor-state';
import { slidePlace, type SlidePlace } from './slide-ref';
import type { PaneLive, PaneProps, SaveState } from './types';
import { copy } from '../../../../themes/active';

/** The stored file behind an office pane: opening it, saving back, and merging the agent's changes. */

interface Loaded {
  bytes: Uint8Array;
  version: number;
  place?: SlidePlace;
}

/** What the open editor has that the store does not yet. */
function useSaveState(tid: string | null, docId: number) {
  const [dirty, setDirty] = useState(false);
  const [saveError, setSaveError] = useState('');
  const saveNow = useRef<(() => Promise<void>) | null>(null);
  const dirtyRef = useRef(false);
  /** Whether what the next save holds includes a change of the user's. */
  const userEdited = useRef(false);
  const saving = useRef<Promise<void>>(Promise.resolve());

  // The saved file goes to the store; the main process makes its text rendering from it.
  const save = (bytes: Uint8Array) => {
    if (!tid) {
      return;
    }

    const byUser = userEdited.current;
    userEdited.current = false;
    saving.current = api.artifacts.saveBytes(tid, docId, bytes, byUser).catch((e) => {
      userEdited.current ||= byUser; // credited with the next save
      throw e;
    });
  };

  const onState: PaneProps['onState'] = (saveState: SaveState, error) => {
    const isDirty = saveState === 'dirty' || saveState === 'saving' || saveState === 'error';
    dirtyRef.current = isDirty;
    setDirty(isDirty);
    setSaveError(saveState === 'error' ? (error?.message ?? copy.editor.office.saveFailed) : '');
  };

  const reset = () => {
    dirtyRef.current = false;
    userEdited.current = false;
    setDirty(false);
  };

  return { dirty, dirtyRef, saveError, saveNow, userEdited, saving, save, onState, reset };
}

interface EditorBridge {
  docId: number;
  loaded: Loaded | null;
  setLoaded: (loaded: Loaded) => void;
  live: { current: PaneLive | null };
  state: ReturnType<typeof useSaveState>;
}

/** Lets the main process merge the agent's changes into the open editor, and writes what is unsaved when asked or on leaving. */
function useEditorBridge({ docId, loaded, setLoaded, live, state }: EditorBridge) {
  const { dirtyRef, saveNow, saving } = state;
  useEffect(() => {
    setOfficeAnswer(async (request) => {
      const pane = live.current;
      if (request.docId !== docId || !pane || !loaded) {
        return null;
      }

      if (request.op === 'begin') {
        // The main process reads the stored file next, so what the user typed has to be in it.
        if (dirtyRef.current) {
          await saveNow.current?.();
        }

        await saving.current;

        return pane.begin();
      }

      if (!(await pane.apply(request.change))) {
        return false;
      }

      setLoaded({ ...loaded, version: request.version });

      return true;
    });

    return () => void setOfficeAnswer(null);
  }, [docId, loaded, setLoaded, live, dirtyRef, saveNow, saving]);

  useEffect(() => {
    const flush = async () => {
      if (dirtyRef.current) {
        await saveNow.current?.().catch(() => undefined);
      }
    };

    const off = onFlushEditors(flush);

    return () => {
      off();
      void flush(); // leaving the tab drops what autosave has not written yet, so write it now
    };
  }, [dirtyRef, saveNow]);
}

export function useOfficeDocument(tid: string | null, docId: number, meta: { format?: string; version: number } | undefined, tick: number) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [missing, setMissing] = useState(false);
  const [empty, setEmpty] = useState(false);
  const [epoch, setEpoch] = useState(0); // bumped to open the same version again, after the file was replaced from here
  const live = useRef<PaneLive | null>(null);
  const state = useSaveState(tid, docId);
  const { dirty, dirtyRef } = state;

  const open = async () => {
    if (!tid) {
      return;
    }

    const [bytes, artifact] = await Promise.all([api.artifacts.getBytes(tid, docId), api.artifacts.get(tid, docId)]);
    if (!bytes || !artifact) {
      return setMissing(true);
    }

    setMissing(false);
    setEmpty(false);
    setEpoch((current) => current + 1);
    state.reset();
    // Opening the same deck again keeps the user on their slide. Read now, while the old editor is still up.
    const place = loaded && artifact.format === 'pptx' ? slidePlace() : undefined;
    setLoaded({ bytes, version: artifact.version, place });
  };

  // First open, and again when the agent changes the file. A save by the user does not change the version, so it never reloads itself.
  // With unsaved edits it waits (the banner offers the choice); once they are saved it catches up. Both files stay in the version history.
  // The list of artifacts can trail a change merged into the open editor, so only a newer version counts.
  const behind = loaded !== null && !!meta && meta.version > loaded.version;
  useEffect(() => {
    if (!tid) {
      return;
    }

    if (!loaded || (behind && !dirtyRef.current)) {
      void open();
    }
    // oxlint-disable-next-line react/exhaustive-deps -- `open` and `loaded` are new every render; only whether a file is loaded matters
  }, [tid, docId, tick, loaded === null, behind, dirty]);

  useEditorBridge({ docId, loaded, setLoaded, live, state });

  return { ...state, loaded, missing, empty, setEmpty, epoch, behind, live, open };
}
