import { useMemo } from 'preact/hooks';
import hljs from 'highlight.js/lib/common';
import ReactDiffViewer, { DiffMethod } from 'react-diff-viewer-continued';
import type { FileChange } from '../../../../shared/ipc';

const STYLES = {
  variables: {
    light: { diffViewerBackground: 'transparent', gutterBackground: 'transparent', codeFoldBackground: 'transparent', emptyLineBackground: 'transparent' },
    dark: { diffViewerBackground: 'transparent', gutterBackground: 'transparent', codeFoldBackground: 'transparent', emptyLineBackground: 'transparent' }
  },
  contentText: { fontSize: '11px', lineHeight: '20px', fontFamily: 'var(--font-mono, ui-monospace, monospace)' },
  gutter: { minWidth: '2.5em', padding: '0 6px' },
  line: { wordBreak: 'break-word' as const }
};

const BY_NAME: Record<string, string> = { dockerfile: 'dockerfile', makefile: 'makefile' };
const BY_EXT: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  py: 'python',
  rb: 'ruby',
  rs: 'rust',
  md: 'markdown',
  yml: 'yaml',
  sh: 'bash',
  zsh: 'bash',
  html: 'xml',
  htm: 'xml',
  svg: 'xml',
  vue: 'xml',
  h: 'c',
  hpp: 'cpp',
  cc: 'cpp',
  kt: 'kotlin',
  cs: 'csharp',
  jsonc: 'json',
  toml: 'ini'
};

/** The highlight.js language for a file, from its name; none when unknown. */
function languageOf(path: string): string | undefined {
  const name = (path.split('/').pop() ?? '').toLowerCase();
  const lang = BY_NAME[name] ?? BY_EXT[name.split('.').pop() ?? ''] ?? name.split('.').pop();

  return lang && hljs.getLanguage(lang) ? lang : undefined;
}

/** One file's change as lines added and removed, drawn by react-diff-viewer. */
export function DiffView({ c, dark = document.documentElement.classList.contains('dark'), tall }: { c: FileChange; dark?: boolean; tall?: boolean }) {
  const language = useMemo(() => languageOf(c.path), [c.path]);
  // Each line is coloured on its own, so a token that spans lines (a block comment) is only coloured where it begins.
  const render = useMemo(
    () =>
      language ? (line: string) => <span dangerouslySetInnerHTML={{ __html: hljs.highlight(line, { language, ignoreIllegals: true }).value }} /> : undefined,
    [language]
  );

  return (
    <div class={`enter-soft mx-2 mb-2 overflow-auto rounded-md border bg-muted/40 select-text ${tall ? '' : 'max-h-72'}`}>
      <ReactDiffViewer
        oldValue={c.before}
        newValue={c.after}
        splitView={false}
        useDarkTheme={dark}
        compareMethod={DiffMethod.LINES}
        extraLinesSurroundingDiff={3}
        renderContent={render}
        styles={STYLES}
      />
    </div>
  );
}
