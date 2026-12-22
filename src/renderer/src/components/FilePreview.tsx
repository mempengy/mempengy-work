import hljs from 'highlight.js/lib/common';
import { ExternalLink, FileText, FolderOpen } from 'lucide-preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { filesTick } from '@/agent';
import { activeId } from '@/state';
import { Markdown } from './Markdown';
import { Button } from './ui/button';
import { Alert } from './ui/alert';
import { api } from '@/api';
import { copy } from '../../../themes/active';
import { classify, parseDelimited } from './file-format';

export const PREVIEWABLE =
  /\.(pptx|docx|pdf|png|jpe?g|gif|webp|svg|bmp|ico|avif|mp4|webm|mov|ogv|m4v|mp3|wav|ogg|m4a|flac|aac|md|markdown|mdx|csv|tsv|txt|log|json|jsonl|ya?ml|toml|ini|cfg|conf|xml|html?|css|scss|less|js|jsx|mjs|cjs|ts|tsx|py|java|kt|go|rs|c|h|cc|cpp|hpp|cs|rb|php|swift|scala|sql|sh|bash|zsh|graphql|gql|diff|patch)$/i;

const MAX_HIGHLIGHT_BYTES = 512 * 1024;
const MAX_TABLE_ROWS = 500;

const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const size = (byteCount: number) => (byteCount > 1_000_000 ? `${(byteCount / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(byteCount / 1000))} KB`);

/** A file from the workspace, drawn in the pane. Supports Office docs, PDF, images, audio/video, Markdown, CSV/TSV, and code/text. */
export function FilePreview({ path }: { path: string }) {
  const [file, setFile] = useState<{ name: string; size: number; mtime: number; bytes: Uint8Array } | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const host = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const tick = filesTick.value;
  const id = activeId.value ?? undefined;

  useEffect(() => {
    let dead = false;
    api.files.read(path, id).then(
      (next) => !dead && (setErr(''), setFile((old) => (old && old.mtime === next.mtime && old.size === next.size ? old : next))),
      (e) => !dead && setErr(errText(e))
    );

    return () => void (dead = true);
  }, [path, id, tick]);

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
  }, []);

  const fileKind = useMemo(() => classify(path, file?.bytes), [path, file]);
  const isOffice = fileKind.kind === 'office';

  const blobUrl = useMemo(() => {
    if (!file || !fileKind.mime) {
      return null;
    }

    const buf = file.bytes.buffer.slice(file.bytes.byteOffset, file.bytes.byteOffset + file.bytes.byteLength) as ArrayBuffer;

    return URL.createObjectURL(new Blob([buf], { type: fileKind.mime }));
  }, [file, fileKind.mime]);

  useEffect(() => {
    return () => {
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
      }
    };
  }, [blobUrl]);

  const textContent = useMemo(() => {
    if (!file || (fileKind.kind !== 'markdown' && fileKind.kind !== 'csv' && fileKind.kind !== 'tsv' && fileKind.kind !== 'text')) {
      return '';
    }

    return new TextDecoder('utf-8', { fatal: false }).decode(file.bytes);
  }, [file, fileKind.kind]);

  const highlighted = useMemo(() => {
    if (fileKind.kind !== 'text' || !fileKind.lang || !file || file.size > MAX_HIGHLIGHT_BYTES) {
      return null;
    }

    if (!hljs.getLanguage(fileKind.lang)) {
      return null;
    }

    try {
      return hljs.highlight(textContent, { language: fileKind.lang, ignoreIllegals: true }).value;
    } catch {
      return null;
    }
  }, [fileKind.kind, fileKind.lang, file, textContent]);

  const table = useMemo(() => {
    if (fileKind.kind !== 'csv' && fileKind.kind !== 'tsv') {
      return null;
    }

    return parseDelimited(textContent, fileKind.kind === 'csv' ? ',' : '\t', MAX_TABLE_ROWS);
  }, [fileKind.kind, textContent]);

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
    const buf = file.bytes.buffer.slice(file.bytes.byteOffset, file.bytes.byteOffset + file.bytes.byteLength) as ArrayBuffer;
    const run = async () => {
      if (/\.pptx$/i.test(path)) {
        const { init } = await import('pptx-preview');
        const frameWidth = Math.min(initialWidth.current - 32, 1100);
        const previewer = init(el, { width: frameWidth, height: Math.round((frameWidth * 9) / 16), mode: 'list' } as Parameters<typeof init>[1]);
        await previewer.preview(buf);
      } else {
        const { renderAsync } = await import('docx-preview');
        await renderAsync(buf, el, undefined, { className: 'docx', inWrapper: true, breakPages: true, ignoreLastRenderedPageBreak: true });
        // Pages are as wide as paper; shrink them to fit a narrow pane.
        const wrap = el.querySelector<HTMLElement>('.docx-wrapper');
        const page = wrap?.querySelector<HTMLElement>('section');
        const pw = page?.offsetWidth ?? 816;
        wrap?.style.setProperty('zoom', String(Math.min(1, (initialWidth.current - 32) / pw)));
      }
    };

    run().then(
      () => !dead && (setBusy(''), setErr('')),
      (e) => !dead && (setBusy(''), setErr(copy.editor.file.drawFailed(errText(e).slice(0, 100))))
    );

    return () => void (dead = true);
    // oxlint-disable-next-line react/exhaustive-deps -- render again only when the pane first gets wide enough, not on every resize
  }, [file, path, isOffice, width >= 100]);

  // Resizing the pane only rescales the already-rendered preview instead of re-parsing the file.
  useEffect(() => {
    const el = host.current;
    if (!el || width < 100) {
      return;
    }

    const wrap = el.querySelector<HTMLElement>('.docx-wrapper');
    if (wrap) {
      const page = wrap.querySelector<HTMLElement>('section');
      const pw = page?.offsetWidth ?? 816;
      wrap.style.setProperty('zoom', String(Math.min(1, (width - 32) / pw)));
    }
  }, [width]);

  const open = (what: 'files:open' | 'files:reveal') =>
    void (what === 'files:open' ? api.files.open(path, id) : api.files.reveal(path, id)).catch((e) => setErr(errText(e)));

  return (
    <div class="flex h-full flex-col">
      <div class="flex h-10 shrink-0 items-center gap-2 border-b px-3 text-xs">
        <FileText size={14} class="shrink-0 text-muted-foreground" />
        <span class="min-w-0 flex-1 truncate font-medium" title={path}>
          {file?.name ?? path}
        </span>
        {file && <span class="shrink-0 text-muted-foreground">{busy || size(file.size)}</span>}
        <Button size="sm" variant="ghost" onClick={() => open('files:open')} title={copy.editor.file.openInApp}>
          <ExternalLink size={13} />
          {copy.editor.file.open}
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label={copy.editor.file.showInFinder}
          title={copy.editor.file.showInFinder}
          onClick={() => open('files:reveal')}
        >
          <FolderOpen size={14} />
        </Button>
      </div>
      <div ref={box} class={fileKind.kind === 'pdf' ? 'relative min-h-0 flex-1 bg-muted/40' : 'scroll-y min-h-0 flex-1 bg-muted/40'}>
        {err && (
          <Alert icon={false} class="m-3">
            {err}
          </Alert>
        )}
        {!file && !err && <div class="py-10 text-center text-xs text-muted-foreground">{copy.common.loading}</div>}
        {file && !err && fileKind.kind === 'pdf' && blobUrl && <iframe src={blobUrl} title={file.name} class="h-full w-full border-0 bg-background" />}
        {file && !err && fileKind.kind === 'image' && blobUrl && (
          <div class="flex min-h-full items-center justify-center p-4">
            <img src={blobUrl} alt={file.name} class="max-h-full max-w-full rounded-md object-contain shadow-card" />
          </div>
        )}
        {file && !err && fileKind.kind === 'video' && blobUrl && (
          <div class="flex min-h-full items-center justify-center p-4">
            <video src={blobUrl} controls class="max-h-full max-w-full rounded-md shadow-card" />
          </div>
        )}
        {file && !err && fileKind.kind === 'audio' && blobUrl && (
          <div class="flex h-full flex-col items-center justify-center gap-3 p-6">
            <div class="text-[13px] font-medium">{file.name}</div>
            <audio src={blobUrl} controls class="w-full max-w-md" />
          </div>
        )}
        {file && !err && fileKind.kind === 'markdown' && (
          <div class="mx-auto max-w-3xl p-4">
            <div class="rounded-lg border bg-card p-6 shadow-card">
              <Markdown text={textContent} />
            </div>
          </div>
        )}
        {file && !err && table && (
          <div class="p-3">
            <div class="overflow-x-auto rounded-lg border bg-card shadow-card">
              <table class="w-full border-collapse text-left text-xs">
                {table.rows.length > 0 && (
                  <thead class="border-b bg-muted/60">
                    <tr>
                      {table.rows[0].map((cell, i) => (
                        <th key={i} class="whitespace-nowrap border-r px-3 py-1.5 font-medium last:border-r-0">
                          {cell}
                        </th>
                      ))}
                    </tr>
                  </thead>
                )}
                <tbody>
                  {table.rows.slice(1).map((row, ri) => (
                    <tr key={ri} class="border-b last:border-b-0 hover:bg-muted/30">
                      {row.map((cell, ci) => (
                        <td key={ci} class="whitespace-nowrap border-r px-3 py-1 last:border-r-0">
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {table.truncated && <div class="mt-2 text-center text-[11px] text-muted-foreground">{copy.editor.file.tableLimit(MAX_TABLE_ROWS)}</div>}
          </div>
        )}
        {file && !err && fileKind.kind === 'text' && (
          <div class="p-3">
            <pre class="select-text overflow-x-auto rounded-lg border bg-card p-4 font-mono text-xs leading-relaxed shadow-card">
              {highlighted ? <code class="hljs" dangerouslySetInnerHTML={{ __html: highlighted }} /> : <code>{textContent}</code>}
            </pre>
          </div>
        )}
        {file && !err && fileKind.kind === 'unsupported' && (
          <div class="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
            <div class="text-[13px] font-medium">{file.name}</div>
            <div class="max-w-xs text-xs text-muted-foreground">{copy.editor.file.unsupported}</div>
            <Button size="sm" variant="outline" onClick={() => open('files:open')}>
              {copy.editor.file.openIt}
            </Button>
          </div>
        )}
        {isOffice && <div ref={host} class="file-preview mx-auto flex flex-col items-center gap-3 p-4" />}
      </div>
    </div>
  );
}
