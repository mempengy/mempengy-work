import { Suspense, lazy } from 'preact/compat';
import type { OfficeFormat } from '@mempengy/shared/features/office/common/format';
import { useEffect } from 'preact/hooks';
import { personaName, useDocs, api, ArtifactMeta, artifactTick, usePaneThreadId, useCommentsStore, flushEditors, save } from '@mempengy/feature-api/renderer';
import { Button } from '@mempengy/ui/components/ui/button';
import { PaneStage } from './PaneStage';
import { PptxHeader } from './PptxHeader';
import { useOfficeDocument } from './use-office-document';
import { officeMeta } from './meta';
import { copy } from '@mempengy/shared/feature-api/shared';
import { copy as officeCopy } from '@mempengy/shared/features/office/copy';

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

    await api.artifacts.saveBytes(tid, docId, await api.artifacts.blank('pptx'));
    await open(true);
  };

  if (!(meta.format in PANES)) {
    return <StoredFile tid={tid} docId={docId} title={meta.title} format={meta.format} bytes={shown.bytes} />;
  }

  const format = meta.format as OfficeFormat;
  const Pane = PANES[format];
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
      <PaneStage threadId={tid} docId={docId} format={format}>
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

/** A file kept from a computer, of a format the editors do not open: what it is, and a way to take it. */
function StoredFile({ tid, docId, title, format, bytes }: { tid: string | null; docId: number; title: string; format: string; bytes: Uint8Array }) {
  const { icon: Icon } = officeMeta(format);
  const size = bytes.byteLength < 1024 * 1024 ? `${Math.max(1, Math.round(bytes.byteLength / 1024))} KB` : `${(bytes.byteLength / 1024 / 1024).toFixed(1)} MB`;
  const download = async () => {
    await flushEditors();
    const fresh = tid ? await api.artifacts.getBytes(tid, docId) : null;
    save(new Blob([(fresh ?? bytes) as BlobPart]), `${title.replace(/[^\w .-]+/g, '').trim() || 'file'}.${format}`);
  };

  return (
    <div class="flex h-full flex-col">
      <Centered icon={<Icon size={28} />} title={title} text={officeCopy.editor.storedFile(format, size)} />
      <div class="flex justify-center pb-6">
        <Button variant="outline" onClick={() => void download()}>
          {officeCopy.editor.downloadFile}
        </Button>
      </div>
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
    return <Centered icon={icon} title={meta?.title ?? formatMeta.noun} text={officeCopy.editor.noFile} />;
  }

  if (isLoaded && !meta?.format) {
    return <Centered icon={icon} title={meta?.title ?? officeCopy.editor.file} text={officeCopy.editor.unsupported} />;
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
      {isStale && <Banner text={officeCopy.editor.changed(personaName())} action={officeCopy.editor.reload} onAction={onReload} />}
      {isSavedElsewhere && !isStale && <Banner text={officeCopy.editor.savedElsewhere} action={officeCopy.editor.reload} onAction={onReload} />}
      {isEmptyDeck && <Banner text={officeCopy.editor.noSlides} action={officeCopy.editor.blankSlide} onAction={onBlankSlide} />}
      {saveError && <div class="border-b bg-destructive/10 px-3 py-1.5 text-xs text-destructive">{officeCopy.editor.saveError(saveError)}</div>}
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
