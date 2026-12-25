import { Suspense, lazy } from 'preact/compat';
import { useEffect } from 'preact/hooks';
import { personaName } from '../../../src/renderer/src/state';
import { useDocs } from '../../../src/renderer/src/docs';
import { api } from '../../../src/renderer/src/api';
import { Button } from '../../../src/renderer/src/components/ui/button';
import { ArtifactMeta } from '../../../src/renderer/src/components/ArtifactMeta';
import { PaneStage } from './PaneStage';
import { PptxHeader } from './PptxHeader';
import { useOfficeDocument } from './use-office-document';
import { artifactTick } from '../../../src/renderer/src/components/editor-state';
import { officeMeta } from './meta';
import { copy } from '../../../src/themes/active';
import { usePaneThreadId } from '../../../src/renderer/src/pane-context';
import { useCommentsStore } from '../../../src/renderer/src/components/pane-view';

// Each editor is a large download (an engine and fonts), so only the format being opened is loaded.
const PANES = {
  pptx: lazy(() => import('./PptxPane')),
  xlsx: lazy(() => import('./XlsxPane'))
};

/**
 * The pane for an `office` artifact. The file lives in the store; the editor opens it, autosaves the user's changes back, and reopens it
 * when the agent replaces it. Changes the user has not saved yet are never thrown away silently: the pane offers the reload instead.
 */
export function OfficeEditor({ docId, dark }: { docId: number; dark: boolean }) {
  const { loadComments } = useCommentsStore();
  const tid = usePaneThreadId();
  const tick = artifactTick.value;
  const meta = useDocs().find((doc) => doc.id === docId);
  const stored = useOfficeDocument(tid, docId, meta, tick);
  const { shown, incoming, missing, isOutdated, isLoadFailed, isFrozen, dirty, saveError, open } = stored;

  // Comments on cells and slides are the same threads documents use; the agent can see, answer and act on them.
  const sheet = meta?.format === 'xlsx' || meta?.format === 'pptx';
  useEffect(() => {
    if (sheet) {
      void loadComments(tid, docId);
    }
  }, [sheet, tid, docId, tick, loadComments]);

  if (missing || !shown || !meta?.format) {
    return <Unavailable meta={meta} isMissing={missing} isLoaded={!!shown} />;
  }

  const addBlankSlide = async () => {
    if (!tid) {
      return;
    }

    await api.artifacts.saveBytes(tid, docId, await api.office.blank('pptx'));
    await open(true);
  };

  const Pane = PANES[meta.format];
  // The pane on screen comes first; a newer file loads in a second one behind it, keyed so it stays mounted when it takes over.
  const panes = incoming ? [shown, incoming] : [shown];

  return (
    <div class="flex h-full flex-col">
      {meta.format === 'pptx' && <PptxHeader docId={docId} />}
      <Banners
        isStale={isOutdated && (dirty || isLoadFailed)}
        isSavedElsewhere={stored.isSavedElsewhere}
        isEmptyDeck={stored.empty && meta.format === 'pptx'}
        saveError={saveError}
        onReload={() => void open(true)}
        onBlankSlide={() => void addBlankSlide()}
      />
      <PaneStage threadId={tid} docId={docId} format={meta.format}>
        {panes.map((file) => (
          <div
            key={`${meta.format}:${docId}:${file.epoch}`}
            // Not the editor's read-only mode, which greys out its toolbar for the length of the load.
            inert={file === shown && isFrozen}
            class={file === shown ? 'h-full' : 'pointer-events-none invisible absolute inset-0 opacity-0'}
          >
            <Suspense fallback={<Centered title={copy.common.opening} />}>
              <Pane
                file={file.bytes}
                artifactId={docId}
                place={file.place}
                dark={dark}
                comment={tid ? { threadId: tid, docId } : undefined}
                {...stored.paneEvents(file.epoch)}
              />
            </Suspense>
          </div>
        ))}
      </PaneStage>
      <div class="flex h-6 shrink-0 items-center justify-end border-t bg-muted/30 px-3">
        <ArtifactMeta docId={docId} align="end" side="top" />
      </div>
    </div>
  );
}

/** What stands in for the editor while the file is opening, or when it cannot be shown. */
function Unavailable({ meta, isMissing, isLoaded }: { meta: { format?: string; title: string } | undefined; isMissing: boolean; isLoaded: boolean }) {
  const formatMeta = officeMeta(meta?.format as Parameters<typeof officeMeta>[0]);
  const icon = <formatMeta.icon size={28} />;
  if (isMissing) {
    return <Centered icon={icon} title={meta?.title ?? formatMeta.noun} text={copy.editor.office.noFile} />;
  }

  if (isLoaded && !meta?.format) {
    return <Centered icon={icon} title={meta?.title ?? copy.editor.office.file} text={copy.editor.office.unsupported} />;
  }

  return <Centered title={copy.common.opening} />;
}

interface BannersProps {
  isStale: boolean;
  isSavedElsewhere: boolean;
  isEmptyDeck: boolean;
  saveError: string;
  onReload: () => void;
  onBlankSlide: () => void;
}

function Banners({ isStale, isSavedElsewhere, isEmptyDeck, saveError, onReload, onBlankSlide }: BannersProps) {
  return (
    <>
      {isStale && <Banner text={copy.editor.office.changed(personaName())} action={copy.editor.office.reload} onAction={onReload} />}
      {isSavedElsewhere && !isStale && <Banner text={copy.editor.office.savedElsewhere} action={copy.editor.office.reload} onAction={onReload} />}
      {isEmptyDeck && <Banner text={copy.editor.office.noSlides} action={copy.editor.office.blankSlide} onAction={onBlankSlide} />}
      {saveError && <div class="border-b bg-destructive/10 px-3 py-1.5 text-xs text-destructive">{copy.editor.office.saveError(saveError)}</div>}
    </>
  );
}

function Banner({ text, action, onAction }: { text: string; action: string; onAction: () => void }) {
  return (
    <div class="flex items-center gap-2 border-b bg-notice/10 px-3 py-1.5 text-xs">
      <span class="flex-1">{text}</span>
      <Button size="sm" variant="outline" onClick={onAction}>
        {action}
      </Button>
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
