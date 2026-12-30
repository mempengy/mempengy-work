import hljs from 'highlight.js/lib/common';
import { useMemo } from 'react';
import { Markdown } from './Markdown';
import { Button } from './ui/button';
import { copy } from '@mempengy/themes/active';
import { parseDelimited, type classify } from './file-format';

/** What each kind of workspace file looks like in the pane. Office documents are drawn by their own libraries instead. */

const MAX_HIGHLIGHT_BYTES = 512 * 1024;
const MAX_TABLE_ROWS = 500;

type FileKind = ReturnType<typeof classify>;

export interface LoadedFile {
  name: string;
  size: number;
  mtime: number;
  bytes: Uint8Array;
}

const decode = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: false }).decode(bytes);

function MediaView({ kind, url, name }: { kind: string; url: string; name: string }) {
  if (kind === 'pdf') {
    return <iframe src={url} title={name} className="h-full w-full border-0 bg-background" />;
  }

  if (kind === 'audio') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6">
        <div className="text-[13px] font-medium">{name}</div>
        <audio src={url} controls className="w-full max-w-md" />
      </div>
    );
  }

  return (
    <div className="flex min-h-full items-center justify-center p-4">
      {kind === 'image' ? (
        <img src={url} alt={name} className="max-h-full max-w-full rounded-md object-contain shadow-card" />
      ) : (
        <video src={url} controls className="max-h-full max-w-full rounded-md shadow-card" />
      )}
    </div>
  );
}

function MarkdownView({ bytes }: { bytes: Uint8Array }) {
  const text = useMemo(() => decode(bytes), [bytes]);

  return (
    <div className="mx-auto max-w-3xl p-4">
      <div className="rounded-lg border bg-card p-6 shadow-card">
        <Markdown text={text} />
      </div>
    </div>
  );
}

function TableView({ bytes, delimiter }: { bytes: Uint8Array; delimiter: ',' | '\t' }) {
  const table = useMemo(() => parseDelimited(decode(bytes), delimiter, MAX_TABLE_ROWS), [bytes, delimiter]);

  return (
    <div className="p-3">
      <div className="overflow-x-auto rounded-lg border bg-card shadow-card">
        <table className="w-full border-collapse text-left text-xs">
          {table.rows.length > 0 && (
            <thead className="border-b bg-muted/60">
              <tr>
                {table.rows[0].map((cell, i) => (
                  <th key={i} className="whitespace-nowrap border-r px-3 py-1.5 font-medium last:border-r-0">
                    {cell}
                  </th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {table.rows.slice(1).map((row, rowIndex) => (
              <tr key={rowIndex} className="border-b last:border-b-0 hover:bg-muted/30">
                {row.map((cell, cellIndex) => (
                  <td key={cellIndex} className="whitespace-nowrap border-r px-3 py-1 last:border-r-0">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {table.truncated && <div className="mt-2 text-center text-[11px] text-muted-foreground">{copy.editor.file.tableLimit(MAX_TABLE_ROWS)}</div>}
    </div>
  );
}

function TextView({ file, language }: { file: LoadedFile; language: string | undefined }) {
  const text = useMemo(() => decode(file.bytes), [file]);
  const highlighted = useMemo(() => {
    if (!language || file.size > MAX_HIGHLIGHT_BYTES || !hljs.getLanguage(language)) {
      return null;
    }

    try {
      return hljs.highlight(text, { language, ignoreIllegals: true }).value;
    } catch {
      return null;
    }
  }, [language, file, text]);

  return (
    <div className="p-3">
      <pre className="select-text overflow-x-auto rounded-lg border bg-card p-4 font-mono text-xs leading-relaxed shadow-card">
        {highlighted ? <code className="hljs" dangerouslySetInnerHTML={{ __html: highlighted }} /> : <code>{text}</code>}
      </pre>
    </div>
  );
}

function Unsupported({ name, onOpen }: { name: string; onOpen: () => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
      <div className="text-[13px] font-medium">{name}</div>
      <div className="max-w-xs text-xs text-muted-foreground">{copy.editor.file.unsupported}</div>
      <Button size="sm" variant="outline" onClick={onOpen}>
        {copy.editor.file.openIt}
      </Button>
    </div>
  );
}

export function FileBody({ file, fileKind, blobUrl, onOpen }: { file: LoadedFile; fileKind: FileKind; blobUrl: string | null; onOpen: () => void }) {
  switch (fileKind.kind) {
    case 'pdf':
    case 'image':
    case 'video':
    case 'audio':
      return blobUrl ? <MediaView kind={fileKind.kind} url={blobUrl} name={file.name} /> : null;
    case 'markdown':
      return <MarkdownView bytes={file.bytes} />;
    case 'csv':
      return <TableView bytes={file.bytes} delimiter="," />;
    case 'tsv':
      return <TableView bytes={file.bytes} delimiter={'\t'} />;
    case 'text':
      return <TextView file={file} language={fileKind.lang} />;
    case 'unsupported':
      return <Unsupported name={file.name} onOpen={onOpen} />;
    default:
      return null;
  }
}
