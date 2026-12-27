/** What kind of preview a file gets, and how delimited text is read. */
const OFFICE_RE = /\.(pptx|docx)$/i;
const PDF_RE = /\.pdf$/i;
const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif'
};
const VIDEO_MIME: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg'
};
const AUDIO_MIME: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  aac: 'audio/aac'
};
const MARKDOWN_RE = /\.(md|markdown|mdx)$/i;
const CSV_RE = /\.csv$/i;
const TSV_RE = /\.tsv$/i;
const LANG_BY_EXT: Record<string, string> = {
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  py: 'python',
  rb: 'ruby',
  java: 'java',
  kt: 'kotlin',
  go: 'go',
  rs: 'rust',
  c: 'c',
  h: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  php: 'php',
  swift: 'swift',
  scala: 'scala',
  sql: 'sql',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  json: 'json',
  jsonl: 'json',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'ini',
  ini: 'ini',
  cfg: 'ini',
  conf: 'ini',
  xml: 'xml',
  html: 'xml',
  htm: 'xml',
  css: 'css',
  scss: 'scss',
  less: 'less',
  diff: 'diff',
  patch: 'diff',
  graphql: 'graphql',
  gql: 'graphql',
  md: 'markdown',
  markdown: 'markdown',
  mdx: 'markdown'
};

type PreviewKind = 'office' | 'pdf' | 'image' | 'video' | 'audio' | 'markdown' | 'csv' | 'tsv' | 'text' | 'unsupported';

const extOf = (path: string) => {
  const base = path.split('/').pop() ?? path;
  const i = base.lastIndexOf('.');

  return i > 0 ? base.slice(i + 1).toLowerCase() : '';
};

const isLikelyText = (bytes: Uint8Array) => {
  const sampleLength = Math.min(bytes.length, 8192);
  for (let i = 0; i < sampleLength; i++) {
    if (bytes[i] === 0) {
      return false;
    }
  }

  return true;
};

/** Extensions that decide the kind by name alone, with the type the browser needs to play or draw them. */
const MEDIA_KINDS = [
  { kind: 'image' as const, mimes: IMAGE_MIME },
  { kind: 'video' as const, mimes: VIDEO_MIME },
  { kind: 'audio' as const, mimes: AUDIO_MIME }
];

const NAMED_KINDS = [
  { kind: 'markdown' as const, pattern: MARKDOWN_RE },
  { kind: 'csv' as const, pattern: CSV_RE },
  { kind: 'tsv' as const, pattern: TSV_RE }
];

export const classify = (path: string, bytes?: Uint8Array): { kind: PreviewKind; mime?: string; lang?: string } => {
  if (OFFICE_RE.test(path)) {
    return { kind: 'office' };
  }

  if (PDF_RE.test(path)) {
    return { kind: 'pdf', mime: 'application/pdf' };
  }

  const ext = extOf(path);
  const media = MEDIA_KINDS.find(({ mimes }) => ext in mimes);
  if (media) {
    return { kind: media.kind, mime: media.mimes[ext] };
  }

  const named = NAMED_KINDS.find(({ pattern }) => pattern.test(path));
  if (named) {
    return { kind: named.kind };
  }

  if (ext in LANG_BY_EXT) {
    return { kind: 'text', lang: LANG_BY_EXT[ext] };
  }

  const isPlainText = ext === 'txt' || ext === 'log' || ext === 'env' || (!!bytes && isLikelyText(bytes));

  return { kind: isPlainText ? 'text' : 'unsupported' };
};

/** Reads a quoted stretch from just after its opening quote: its text, and where its closing quote is. */
function readQuoted(input: string, from: number) {
  let text = '';
  for (let i = from; i < input.length; i++) {
    if (input[i] !== '"') {
      text += input[i];
    } else if (input[i + 1] === '"') {
      text += '"';
      i++;
    } else {
      return { text, end: i };
    }
  }

  return { text, end: input.length };
}

export const parseDelimited = (input: string, sep: string, maxRows: number): { rows: string[][]; truncated: boolean } => {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  const endCell = () => {
    row.push(cell);
    cell = '';
  };

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '"' && cell === '') {
      const quoted = readQuoted(input, i + 1);
      cell = quoted.text;
      i = quoted.end;
    } else if (ch === sep) {
      endCell();
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && input[i + 1] === '\n') {
        i++;
      }

      endCell();
      // A blank line is not a row.
      if (row.length > 1 || row[0] !== '') {
        rows.push(row);
      }

      row = [];
      if (rows.length >= maxRows + 1) {
        return { rows, truncated: i < input.length - 1 };
      }
    } else {
      cell += ch;
    }
  }

  if (cell !== '' || row.length > 0) {
    endCell();
    rows.push(row);
  }

  return { rows, truncated: false };
};
