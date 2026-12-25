import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '../../../src/renderer/src/api';
import { onDocSaved, onFlushEditors, onOfficeRequest, tellDocSaved } from '../../../src/renderer/src/components/editor-state';
import { canTakeEdit, dropIncoming, receiveFile, showIncoming, type FileSlots } from './file-slots';
import { slidePlace, type SlidePlace } from './slide-ref';
import type { PaneLive, PaneProps, SaveState } from './types';
import { copy } from '../../../src/themes/active';
import { usePaneDom } from '../../../src/renderer/src/components/pane-view';

/** The stored file behind an office pane: opening it, saving back, and merging the agent's changes. */

interface Loaded {
  bytes: Uint8Array;
  version: number;
  epoch: number;
  place?: SlidePlace;
}

/** What one pane has handed over so far. It counts once that pane is the one on screen. */
interface PaneHandles {
  saveNow?: () => Promise<void>;
  live?: PaneLive;
  isEmpty?: boolean;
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
    saving.current = api.artifacts.saveBytes(tid, docId, bytes, byUser).then(
      () => tellDocSaved(tid, docId, saving),
      (e) => {
        userEdited.current ||= byUser; // credited with the next save
        throw e;
      }
    );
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
  tid: string | null;
  docId: number;
  slots: { current: FileSlots<Loaded> };
  update: (change: (slots: FileSlots<Loaded>) => FileSlots<Loaded>) => void;
  live: { current: PaneLive | null };
  state: ReturnType<typeof useSaveState>;
}

/** Lets the main process merge the agent's changes into the open editor, and writes what is unsaved when asked or on leaving. */
function useEditorBridge({ tid, docId, slots, update, live, state }: EditorBridge) {
  const { dirtyRef, saveNow, saving } = state;
  useEffect(() => {
    const stopAnswering = onOfficeRequest(async (request) => {
      const pane = live.current;
      if (request.docId !== docId || !tid || !pane || !slots.current.shown) {
        return null;
      }

      if (request.op === 'begin') {
        // The list of artifacts can trail the store, so ask the store itself. With no answer the agent edits the stored file.
        const stored = await api.artifacts.get(tid, docId);
        if (!stored || !canTakeEdit(slots.current, stored.version)) {
          return null;
        }

        // The main process reads the stored file next, so what the user typed has to be in it.
        if (dirtyRef.current) {
          await saveNow.current?.();
        }

        await saving.current;

        return pane.begin();
      }

      if (slots.current.incoming || !(await pane.apply(request.change))) {
        return false;
      }

      update(({ shown, incoming }) => ({ shown: shown && { ...shown, version: request.version }, incoming }));

      return true;
    });

    return stopAnswering;
    // oxlint-disable-next-line react/exhaustive-deps -- `update` only writes a ref and its state
  }, [tid, docId, slots, live, dirtyRef, saveNow, saving]);

  useEffect(() => {
    const flush = async () => {
      if (dirtyRef.current) {
        await saveNow.current?.().catch(() => undefined);
      }

      await saving.current.catch(() => undefined);
    };

    const off = onFlushEditors(flush);

    return () => {
      off();
      void flush(); // leaving the tab drops what autosave has not written yet, so write it now
    };
  }, [dirtyRef, saveNow, saving]);
}

interface PaneBridge extends Pick<EditorBridge, 'slots' | 'update' | 'live' | 'state'> {
  setEmpty: (isEmpty: boolean) => void;
  setFailedVersion: (version: number) => void;
}

/** What one pane reports, by the epoch of its copy. A pane that is loading, or about to be replaced, has no say over what is saved. */
function usePaneEvents({ slots, update, live, state, setEmpty, setFailedVersion }: PaneBridge) {
  const handles = useRef(new Map<number, PaneHandles>());

  /** The pane of that copy is on screen: its handles are the ones to use. */
  const adopt = (epoch: number) => {
    const handle = handles.current.get(epoch);
    state.saveNow.current = handle?.saveNow ?? state.saveNow.current;
    live.current = handle?.live ?? live.current;
    setEmpty(!!handle?.isEmpty);
  };

  return (epoch: number) => {
    const isShown = () => slots.current.shown?.epoch === epoch;
    const isActive = () => isShown() && !slots.current.incoming;
    const keep = (handle: PaneHandles) => {
      handles.current.set(epoch, { ...handles.current.get(epoch), ...handle });
      if (isShown()) {
        adopt(epoch);
      }
    };

    return {
      onSave: (bytes: Uint8Array) => {
        if (isActive()) {
          state.save(bytes);
        }
      },
      onState: (saveState: SaveState, error?: Error) => {
        if (isActive()) {
          state.onState(saveState, error);
        }
      },
      onUserEdit: () => {
        if (isActive()) {
          state.userEdited.current = true;
        }
      },
      // Kept until the next pane replaces it, so leaving the tab can still save.
      onReady: (saveNow: () => Promise<void>) => keep({ saveNow }),
      onLive: (paneLive: PaneLive) => keep({ live: paneLive }),
      onEmpty: (isEmpty: boolean) => keep({ isEmpty }),
      onPainted: () => {
        if (slots.current.incoming?.epoch !== epoch) {
          return;
        }

        state.reset();
        update((current) => showIncoming(current, epoch));
        adopt(epoch);
        handles.current = new Map([[epoch, handles.current.get(epoch) ?? {}]]);
      },
      onFail: () => {
        if (slots.current.incoming?.epoch === epoch) {
          setFailedVersion(slots.current.incoming.version);
          update((current) => dropIncoming(current, epoch));
        }
      }
    };
  };
}

interface FileReader extends Pick<PaneBridge, 'slots' | 'update' | 'state' | 'setEmpty' | 'setFailedVersion'> {
  tid: string | null;
  docId: number;
}

/** Reads the stored file into a new copy for a pane. */
function useFileReader({ tid, docId, slots, update, state, setEmpty, setFailedVersion }: FileReader) {
  const paneDom = usePaneDom();
  const [missing, setMissing] = useState(false);
  const epochs = useRef(0);
  const reads = useRef(0);

  /** Reads the stored file. `isForced` opens it even over unsaved edits, or when its version is the one already open. */
  const open = async (isForced = false) => {
    if (!tid) {
      return;
    }

    const read = ++reads.current;
    const [bytes, artifact] = await Promise.all([api.artifacts.getBytes(tid, docId), api.artifacts.get(tid, docId)]);
    if (read !== reads.current) {
      return;
    }

    if (!bytes || !artifact) {
      return setMissing(true);
    }

    const { shown } = slots.current;
    if (!isForced && shown && (state.dirtyRef.current || artifact.version <= shown.version)) {
      return;
    }

    setMissing(false);
    setFailedVersion(0);
    const canSwap = !!shown && !missing && artifact.format === 'pptx';
    if (!canSwap) {
      state.reset();
      setEmpty(false);
    }

    // Opening the same deck again keeps the user on their slide.
    const place = canSwap ? slidePlace(paneDom()) : undefined;
    const file = { bytes, version: artifact.version, epoch: ++epochs.current, place };
    update((current) => receiveFile(current, file, canSwap));
  };

  return { open, missing };
}

export function useOfficeDocument(tid: string | null, docId: number, meta: { format?: string; version: number } | undefined, tick: number) {
  const [files, setFiles] = useState<FileSlots<Loaded>>({ shown: null, incoming: null });
  /** The same as `files`, for callbacks that run before the next render. */
  const slots = useRef(files);
  const [empty, setEmpty] = useState(false);
  /** The version that would not open. It is not tried again on its own. */
  const [failedVersion, setFailedVersion] = useState(0);
  const live = useRef<PaneLive | null>(null);
  const state = useSaveState(tid, docId);
  const { dirty, dirtyRef } = state;

  const update = (change: (current: FileSlots<Loaded>) => FileSlots<Loaded>) => {
    slots.current = change(slots.current);
    setFiles(slots.current);
  };

  const { open, missing } = useFileReader({ tid, docId, slots, update, state, setEmpty, setFailedVersion });

  // First open, and again when the agent changes the file. A save by the user does not change the version, so it never reloads itself.
  // With unsaved edits it waits (the banner offers the choice); once they are saved it catches up. Both files stay in the version history.
  // The list of artifacts can trail a change merged into the open editor, so only a newer version counts.
  const { shown, incoming } = files;
  const newest = incoming ?? shown;
  const behind = newest !== null && !!meta && meta.version > Math.max(newest.version, failedVersion);
  useEffect(() => {
    if (!tid) {
      return;
    }

    if (!slots.current.shown || (behind && !dirtyRef.current)) {
      void open();
    }
    // oxlint-disable-next-line react/exhaustive-deps -- `open` is new every render
  }, [tid, docId, tick, shown === null, behind, dirty]);

  useEditorBridge({ tid, docId, slots, update, live, state });

  // The same file saved in another split pane or window: open what it saved, so that this pane never saves its older copy over it.
  // With unsaved edits here it waits, and says so, as it does for the agent's changes.
  const openRef = useRef(open);
  openRef.current = open;
  const [isSavedElsewhere, setSavedElsewhere] = useState(false);
  useEffect(
    () =>
      onDocSaved((threadId, savedDocId, savedBy) => {
        if (threadId !== tid || savedDocId !== docId || savedBy === state.saving || !slots.current.shown) {
          return;
        }

        if (dirtyRef.current) {
          setSavedElsewhere(true);
        } else {
          void openRef.current(true);
        }
      }),
    [tid, docId, state.saving, dirtyRef]
  );
  useEffect(() => setSavedElsewhere(false), [shown?.epoch, tid, docId]);

  const paneEvents = usePaneEvents({ slots, update, live, state, setEmpty, setFailedVersion });

  /** The store holds a newer file than the one on screen. */
  const isOutdated = shown !== null && !!meta && meta.version > shown.version;

  return {
    dirty,
    saveError: state.saveError,
    shown,
    incoming,
    missing,
    empty,
    isOutdated,
    isSavedElsewhere: isSavedElsewhere && dirty,
    isLoadFailed: failedVersion > 0,
    /** The pane on screen takes no input while its replacement is on the way, so nothing old is saved over the newer file. */
    isFrozen: !!incoming || (isOutdated && !dirty),
    paneEvents,
    open
  };
}
