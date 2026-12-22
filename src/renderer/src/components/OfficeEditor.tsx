import { Suspense, lazy } from 'preact/compat';
import { useEffect, useRef, useState } from 'preact/hooks';
import { activeId, personaName } from '@/state';
import { docList } from '@/docs';
import { api } from '@/api';
import { Button } from './ui/button';
import { ArtifactMeta } from './ArtifactMeta';
import { CommentsPanel, loadComments } from './doc-comments';
import { goToCell } from './office/cell-ref';
import { goToSlide, slidePlace, type SlidePlace } from './office/slide-ref';
import { artifactTick, onFlushEditors, setOfficeAnswer } from './editor-state';
import { officeMeta } from './rightpane/office-meta';
import type { PaneLive, PaneProps, SaveState } from './office/types';
import { copy } from '../../../themes/active';

// Each editor is a large download (an engine and fonts), so only the format being opened is loaded.
const PANES = {
  pptx: lazy(() => import('./office/PptxPane')),
  xlsx: lazy(() => import('./office/XlsxPane'))
};

interface Loaded {
  bytes: Uint8Array;
  version: number;
  place?: SlidePlace;
}

/**
 * The pane for an `office` artifact. The file lives in the store; the editor opens it, autosaves the user's changes back, and reopens it
 * when the agent replaces it. Changes the user has not saved yet are never thrown away silently: the pane offers the reload instead.
 */
export function OfficeEditor({ docId, dark }: { docId: number; dark: boolean }) {
  const tid = activeId.value;
  const tick = artifactTick.value;
  const meta = docList.value.find((doc) => doc.id === docId);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [missing, setMissing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [empty, setEmpty] = useState(false);
  const [epoch, setEpoch] = useState(0); // bumped to open the same version again, after the file was replaced from here
  const saveNow = useRef<(() => Promise<void>) | null>(null);
  const dirtyRef = useRef(false);
  const live = useRef<PaneLive | null>(null);
  /** Whether what the next save holds includes a change of the user's. */
  const userEdited = useRef(false);
  const saving = useRef<Promise<void>>(Promise.resolve());

  // Comments on cells and slides are the same threads documents use; the agent can see, answer and act on them.
  const sheet = meta?.format === 'xlsx' || meta?.format === 'pptx';
  useEffect(() => {
    if (sheet) {
      void loadComments(tid, docId);
    }
  }, [sheet, tid, docId, tick]);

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
    setEpoch((epoch) => epoch + 1);
    dirtyRef.current = false;
    userEdited.current = false;
    setDirty(false);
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
  }, [docId, loaded]);

  const onState: PaneProps['onState'] = (saveState: SaveState, error) => {
    const isDirty = saveState === 'dirty' || saveState === 'saving' || saveState === 'error';
    dirtyRef.current = isDirty;
    setDirty(isDirty);
    setSaveError(saveState === 'error' ? (error?.message ?? copy.editor.office.saveFailed) : '');
  };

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
  }, []);

  const formatMeta = officeMeta(meta?.format);
  if (missing) {
    return <Centered icon={<formatMeta.icon size={28} />} title={meta?.title ?? formatMeta.noun} text={copy.editor.office.noFile} />;
  }

  if (loaded && !meta?.format) {
    return <Centered icon={<formatMeta.icon size={28} />} title={meta?.title ?? copy.editor.office.file} text={copy.editor.office.unsupported} />;
  }

  if (!loaded || !meta?.format) {
    return <Centered title={copy.common.opening} />;
  }

  const Pane = PANES[meta.format];

  return (
    <div class="flex h-full flex-col">
      {behind && dirty && (
        <div class="flex items-center gap-2 border-b bg-notice/10 px-3 py-1.5 text-xs">
          <span class="flex-1">{copy.editor.office.changed(personaName())}</span>
          <Button size="sm" variant="outline" onClick={() => void open()}>
            {copy.editor.office.reload}
          </Button>
        </div>
      )}
      {empty && meta.format === 'pptx' && (
        <div class="flex items-center gap-2 border-b bg-notice/10 px-3 py-1.5 text-xs">
          <span class="flex-1">{copy.editor.office.noSlides}</span>
          <Button
            size="sm"
            variant="outline"
            onClick={async () => {
              if (!tid) {
                return;
              }

              await api.artifacts.saveBytes(tid, docId, await api.office.blank('pptx'));
              await open();
            }}
          >
            {copy.editor.office.blankSlide}
          </Button>
        </div>
      )}
      {saveError && <div class="border-b bg-destructive/10 px-3 py-1.5 text-xs text-destructive">{copy.editor.office.saveError(saveError)}</div>}
      <div class="relative min-h-0 flex-1">
        <Suspense fallback={<Centered title={copy.common.opening} />}>
          <Pane
            key={`${meta.format}:${docId}:${epoch}`}
            file={loaded.bytes}
            artifactId={docId}
            place={loaded.place}
            dark={dark}
            onSave={save}
            onState={onState}
            onUserEdit={() => (userEdited.current = true)}
            onEmpty={setEmpty}
            onLive={(replica) => (live.current = replica)}
            comment={tid ? { threadId: tid, docId } : undefined}
            onReady={(fn) => {
              saveNow.current = fn; // kept until the next editor replaces it, so leaving the tab can still save
            }}
          />
        </Suspense>
        {sheet && (
          <CommentsPanel
            id={tid}
            doc={docId}
            onJump={(comment) => (meta?.format === 'pptx' ? goToSlide(comment.quote) : void goToCell(comment.quote))}
            empty={meta?.format === 'pptx' ? copy.editor.office.commentSlideHint : copy.editor.office.commentCellHint}
          />
        )}
      </div>
      <div class="flex h-6 shrink-0 items-center justify-end border-t bg-muted/30 px-3">
        <ArtifactMeta docId={docId} align="end" side="top" />
      </div>
    </div>
  );
}

function Centered({ icon, title, text }: { icon?: preact.ComponentChildren; title: string; text?: string }) {
  return (
    <div class="flex h-full flex-col items-center justify-center gap-2 px-8 text-center text-sm text-muted-foreground">
      {icon}
      <div class="font-medium text-foreground">{title}</div>
      {text && <div>{text}</div>}
    </div>
  );
}
