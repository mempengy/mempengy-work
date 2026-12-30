import { placeOf } from '../state/library';
import { Download, ExternalLink, FileText, FolderOpen } from 'lucide-react';
import type { RefObject } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { filesTick } from '@/agent';

import { Button } from './ui/button';
import { Alert } from './ui/alert';
import { api } from '@/api';
import { copy } from '@mempengy/themes/active';
import { classify } from './file-format';
import { FileBody, type LoadedFile } from './file-views';
import { usePaneThreadId } from '@/pane-context';
import { renderSurface } from '../surface';
import { downloadWorkspaceFile } from '../transport/web-files';

export const PREVIEWABLE =
  /\.(pptx|docx|pdf|png|jpe?g|gif|webp|svg|bmp|ico|avif|mp4|webm|mov|ogv|m4v|mp3|wav|ogg|m4a|flac|aac|md|markdown|mdx|csv|tsv|txt|log|json|jsonl|ya?ml|toml|ini|cfg|conf|xml|html?|css|scss|less|js|jsx|mjs|cjs|ts|tsx|py|java|kt|go|rs|c|h|cc|cpp|hpp|cs|rb|php|swift|scala|sql|sh|bash|zsh|graphql|gql|diff|patch)$/i;

const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const size = (byteCount: number) => (byteCount > 1_000_000 ? `${(byteCount / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(byteCount / 1000))} KB`);

/** A file's bytes, read again after the agent writes. */
function useWorkspaceFile(path: string, threadId: string | undefined) {
  const [file, setFile] = useState<LoadedFile | null>(null);
  const [err, setErr] = useState('');
  const tick = filesTick.value;
  useEffect(() => {
    let dead = false;
    api.files.read(path, threadId).then(
      (next) => !dead && (setErr(''), setFile((old) => (old && old.mtime === next.mtime && old.size === next.size ? old : next))),
      (e) => !dead && setErr(errText(e))
    );

    return () => void (dead = true);
  }, [path, threadId, tick]);

  return { file, err, setErr };
}

/** The width of the pane, once it settles. */
function usePaneWidth(box: RefObject<HTMLDivElement | null>) {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) {
      return;
    }

    let timer: ReturnType<typeof setTimeout>;
    const ro = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => setWidth((current) => (Math.abs(current - el.clientWidth) > 24 ? el.clientWidth : current)), 150);
    });
    ro.observe(el);
    setWidth(el.clientWidth);

    return () => {
      clearTimeout(timer);

      return ro.disconnect();
    };
  }, [box]);

  return width;
}

const bufferOf = (bytes: Uint8Array) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

/** An object URL for the file, revoked when it is replaced. */
function useBlobUrl(file: LoadedFile | null, mime: string | undefined) {
  const blobUrl = useMemo(() => (file && mime ? URL.createObjectURL(new Blob([bufferOf(file.bytes)], { type: mime })) : null), [file, mime]);
  useEffect(() => {
    return () => {
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
      }
    };
  }, [blobUrl]);

  return blobUrl;
}

/** Pages are as wide as paper; shrink them to fit a narrow pane. */
function fitPages(el: HTMLElement, width: number) {
  const wrap = el.querySelector<HTMLElement>('.docx-wrapper');
  const page = wrap?.querySelector<HTMLElement>('section');
  wrap?.style.setProperty('zoom', String(Math.min(1, (width - 32) / (page?.offsetWidth ?? 816))));
}

async function drawOffice(el: HTMLElement, path: string, bytes: Uint8Array, width: number) {
  if (/\.pptx$/i.test(path)) {
    const { init } = await import('pptx-preview');
    const frameWidth = Math.min(width - 32, 1100);
    const previewer = init(el, { width: frameWidth, height: Math.round((frameWidth * 9) / 16), mode: 'list' } as Parameters<typeof init>[1]);
    await previewer.preview(bufferOf(bytes));
  } else {
    const { renderAsync } = await import('docx-preview');
    await renderAsync(bufferOf(bytes), el, undefined, { className: 'docx', inWrapper: true, breakPages: true, ignoreLastRenderedPageBreak: true });
    fitPages(el, width);
  }
}

interface OfficeDrawing {
  host: RefObject<HTMLDivElement | null>;
  file: LoadedFile | null;
  path: string;
  isOffice: boolean;
  width: number;
  setErr: (error: string) => void;
}

/** Draws a Word or PowerPoint file into `host`; returns what to say while it does. */
function useOfficeDrawing({ host, file, path, isOffice, width, setErr }: OfficeDrawing) {
  const [busy, setBusy] = useState('');
  const initialWidth = useRef(width);
  initialWidth.current = width;
  useEffect(() => {
    const el = host.current;
    if (!el || !file || !isOffice || initialWidth.current < 100) {
      return;
    }

    let dead = false;
    el.replaceChildren();
    setBusy(copy.editor.file.drawing);
    drawOffice(el, path, file.bytes, initialWidth.current).then(
      () => !dead && (setBusy(''), setErr('')),
      (e) => !dead && (setBusy(''), setErr(copy.editor.file.drawFailed(errText(e).slice(0, 100))))
    );

    return () => void (dead = true);
    // oxlint-disable-next-line react/exhaustive-deps -- render again only when the pane first gets wide enough, not on every resize
  }, [file, path, isOffice, width >= 100]);

  // Resizing the pane only rescales the already-rendered preview instead of re-parsing the file.
  useEffect(() => {
    if (host.current && width >= 100) {
      fitPages(host.current, width);
    }
  }, [host, width]);

  return busy;
}

interface FileHeaderProps {
  path: string;
  file: LoadedFile | null;
  busy: string;
  isWeb: boolean;
  onOpen: () => void;
  onReveal: () => void;
  onDownload: () => void;
}

function FileHeader({ path, file, busy, isWeb, onOpen, onReveal, onDownload }: FileHeaderProps) {
  return (
    <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3 text-xs">
      <FileText size={14} className="shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate font-medium" title={path}>
        {file?.name ?? path}
      </span>
      {file && <span className="shrink-0 text-muted-foreground">{busy || size(file.size)}</span>}
      {isWeb ? (
        <Button size="sm" variant="ghost" onClick={onDownload} title={copy.editor.file.downloadCopyNote}>
          <Download size={13} />
          {copy.editor.file.download}
        </Button>
      ) : (
        <>
          <Button size="sm" variant="ghost" onClick={onOpen} title={copy.editor.file.openInApp}>
            <ExternalLink size={13} />
            {copy.editor.file.open}
          </Button>
          <Button size="icon" variant="ghost" aria-label={copy.editor.file.showInFinder} title={copy.editor.file.showInFinder} onClick={onReveal}>
            <FolderOpen size={14} />
          </Button>
        </>
      )}
    </div>
  );
}

/** A file from the workspace, drawn in the pane. Supports Office docs, PDF, images, audio/video, Markdown, CSV/TSV, and code/text. */
export function FilePreview({ path }: { path: string }) {
  const host = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const id = usePaneThreadId() ?? undefined;
  const { file, err, setErr } = useWorkspaceFile(path, id);
  const width = usePaneWidth(box);
  const fileKind = useMemo(() => classify(path, file?.bytes), [path, file]);
  const isOffice = fileKind.kind === 'office';
  const blobUrl = useBlobUrl(file, fileKind.mime);
  const busy = useOfficeDrawing({ host, file, path, isOffice, width, setErr });

  const isWeb = renderSurface() === 'web' || !!placeOf(id);
  const run = (action: Promise<unknown>) => void action.catch((e) => setErr(errText(e)));
  const download = () => downloadWorkspaceFile(path, id);
  const openInApp = () => (isWeb ? download() : run(api.files.open(path, id)));

  return (
    <div className="flex h-full flex-col">
      <FileHeader path={path} file={file} busy={busy} isWeb={isWeb} onOpen={openInApp} onReveal={() => run(api.files.reveal(path, id))} onDownload={download} />
      <div ref={box} className={fileKind.kind === 'pdf' ? 'relative min-h-0 flex-1 bg-muted/40' : 'scroll-y min-h-0 flex-1 bg-muted/40'}>
        {err && (
          <Alert icon={false} className="m-3">
            {err}
          </Alert>
        )}
        {!file && !err && <div className="py-10 text-center text-xs text-muted-foreground">{copy.common.loading}</div>}
        {file && !err && <FileBody file={file} fileKind={fileKind} blobUrl={blobUrl} onOpen={openInApp} />}
        {isOffice && <div ref={host} className="file-preview mx-auto flex flex-col items-center gap-3 p-4" />}
      </div>
    </div>
  );
}
