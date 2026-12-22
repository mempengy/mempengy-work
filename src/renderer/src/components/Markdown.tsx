import type commonHighlighter from 'highlight.js/lib/common';
import { signal } from '@preact/signals';
import { Check, Copy } from 'lucide-preact';
import type { ComponentChildren, JSX } from 'preact';
import { memo } from 'preact/compat';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { remarkArtifactLinks } from '../../../shared/inline-artifact-links';
import { MermaidDiagram } from './MermaidDiagram';
import { ArtifactLink } from './ArtifactLink';
import type { ArtifactKind } from '../../../shared/ipc';
import { copy as catalog } from '../../../themes/active';

const textFromChildren = (children: any): string => {
  if (typeof children === 'string') {
    return children;
  }

  if (Array.isArray(children)) {
    return children.map(textFromChildren).join('');
  }

  if (children?.props?.children !== undefined) {
    return textFromChildren(children.props.children);
  }

  return '';
};

const darkSignal = signal(typeof document !== 'undefined' && document.documentElement.classList.contains('dark'));
let darkObserver: MutationObserver | null = null;

function useIsDark() {
  if (!darkObserver && typeof document !== 'undefined') {
    const sync = () => {
      darkSignal.value = document.documentElement.classList.contains('dark');
    };

    sync();
    darkObserver = new MutationObserver(sync);
    darkObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  }

  return darkSignal.value;
}

type Hljs = typeof commonHighlighter;
const hljsLoaded = signal<Hljs | null>(null);
let hljsLoading = false;

/** The highlighter is a large download, so it is fetched when the first code block shows; that block re-renders once it is here. */
function useHljs(): Hljs | null {
  if (!hljsLoaded.value && !hljsLoading) {
    hljsLoading = true;
    void import('highlight.js/lib/common').then((m) => (hljsLoaded.value = m.default));
  }

  return hljsLoaded.value;
}

function PreBlock({ code, lang, children, ...p }: JSX.IntrinsicElements['pre'] & { code: string; lang?: string; children?: ComponentChildren }) {
  const [copied, setCopied] = useState(false);
  const hljs = useHljs();
  const highlighted = useMemo(() => {
    if (!hljs || !lang || !hljs.getLanguage(lang)) {
      return null;
    }

    try {
      return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
    } catch {
      return null;
    }
  }, [hljs, code, lang]);
  const copy = () => {
    void navigator.clipboard?.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  if (lang) {
    return (
      <div class="my-3 overflow-hidden rounded-md border bg-muted/50">
        <div class="flex items-center justify-between border-b border-border/70 bg-muted/60 px-3 py-1.5 text-[11px] text-muted-foreground">
          <span class="font-mono">{lang}</span>
          <button
            type="button"
            aria-label={copied ? catalog.common.copied : catalog.editor.code.copy}
            onClick={copy}
            class="press flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {copied ? <Check size={11} class="text-success" /> : <Copy size={11} />}
            <span>{copied ? catalog.common.copied : catalog.common.copy}</span>
          </button>
        </div>
        <pre {...p} class="!m-0 !rounded-none !border-0 !bg-transparent">
          {highlighted ? <code class="hljs" dangerouslySetInnerHTML={{ __html: highlighted }} /> : children}
        </pre>
      </div>
    );
  }

  return (
    <div class="group/code relative my-3">
      <pre {...p} class="!my-0 pr-10">
        {children}
      </pre>
      <button
        type="button"
        aria-label={copied ? catalog.common.copied : catalog.editor.code.copy}
        onClick={copy}
        class="press absolute right-2 top-2 grid size-6 place-items-center rounded-sm border bg-card/90 text-muted-foreground opacity-0 shadow-card transition-[opacity,background-color,color,transform] hover:bg-accent hover:text-foreground group-hover/code:opacity-100 focus-visible:opacity-100"
      >
        {copied ? <Check size={12} class="text-success" /> : <Copy size={12} />}
      </button>
    </div>
  );
}

const remark = [remarkGfm, remarkArtifactLinks];
const MENTION = '#mention:';
const makeComponents = (dark: boolean, live: boolean, mentions?: Record<string, string>) => ({
  // Links leave the app (the main process hands them to the system browser). Only the safe schemes survive urlTransform.
  // A "@Name" of a huddle member is written as a link to #mention:Name, and drawn in that member's colour.
  a: ({ node: _n, ...p }: any) => {
    const name = typeof p.href === 'string' && p.href.startsWith(MENTION) ? p.href.slice(MENTION.length) : null;
    if (name !== null) {
      return <span style={{ color: mentions?.[name.toLowerCase()], fontWeight: 600 }}>{p.children}</span>;
    }

    return <a {...p} target="_blank" rel="noreferrer noopener" />;
  },
  'pengy-artifact-link': ({ node, ...p }: any) => {
    const props = node?.properties ?? p;

    return (
      <ArtifactLink artifactId={Number(props['data-artifact-id'])} kind={props['data-artifact-kind'] as ArtifactKind} title={props['data-artifact-title']} />
    );
  },
  // Wide tables scroll instead of stretching the chat.
  table: ({ node: _n, ...p }: any) => (
    <div class="md-table">
      <table {...p} />
    </div>
  ),
  // Render fenced ```mermaid inline once streaming completes (avoid flashing parse errors mid-stream).
  pre: ({ node, children, ...p }: any) => {
    const codeNode = node?.children?.[0];
    const cls = codeNode?.properties?.className;
    const clsList = Array.isArray(cls) ? cls.map(String) : typeof cls === 'string' ? cls.split(/\s+/) : [];
    const lang = clsList.find((c) => c.startsWith('language-'))?.slice('language-'.length);
    const raw = String(codeNode?.children?.[0]?.value ?? textFromChildren(children)).replace(/\n$/, '');
    if (lang === 'mermaid') {
      if (!live) {
        return <MermaidDiagram code={raw} dark={dark} />;
      }

      return (
        <div class="my-3 overflow-hidden rounded-md border bg-card">
          <div class="border-b bg-muted/40 px-3 py-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            {catalog.editor.mermaid.drawing}
          </div>
          <pre class="!m-0 !rounded-none !border-0">
            <code>{raw}</code>
          </pre>
        </div>
      );
    }

    return (
      <PreBlock code={raw} lang={lang} {...p}>
        {children}
      </PreBlock>
    );
  }
});

/** Wraps every word of prose in <span class="tok">, so words that appear later can fade in. Code is left alone. */
function fadeWords() {
  const walk = (node: any) => {
    if (!node.children || node.tagName === 'pre' || node.tagName === 'code') {
      return;
    }

    const out: any[] = [];
    for (const c of node.children) {
      if (c.type === 'text') {
        for (const part of String(c.value).split(/(\s+)/)) {
          if (!part) {
            continue;
          }

          out.push(
            /^\s+$/.test(part)
              ? { type: 'text', value: part }
              : { type: 'element', tagName: 'span', properties: { className: ['tok'] }, children: [{ type: 'text', value: part }] }
          );
        }
      } else {
        walk(c);
        out.push(c);
      }
    }

    node.children = out;
  };

  return (tree: any) => walk(tree);
}

const rehypeLive = [fadeWords];

/**
 * Smooths a bursty token stream: words are released at a steady pace (faster when the backlog grows), only whole
 * words, so each one can fade in. A message that is already complete on mount is shown at once.
 */
/** How much of each keyed message has been revealed, so a message that replaces a draft can carry on from where the draft got to. */
export const revealed = new Map<string, number>();

export function useReveal(full: string, streaming: boolean, startAt?: number, key?: string) {
  const [n, setN] = useState(startAt ?? (streaming ? 0 : full.length));
  useEffect(() => {
    if (key) {
      revealed.set(key, n);
    }
  }, [key, n]);
  const latest = useRef({ full, streaming });
  latest.current = { full, streaming };
  const caughtUp = n >= full.length;
  useEffect(() => {
    if (caughtUp && !streaming) {
      return;
    }

    let raf = 0;
    let last = 0;
    const tick = (t: number) => {
      raf = requestAnimationFrame(tick);
      if (t - last < 40) {
        return;
      } // ~25 releases a second

      last = t;
      const { full, streaming } = latest.current;
      setN((cur) => {
        if (cur >= full.length) {
          return cur;
        }

        const limit = streaming ? Math.max(cur, full.search(/\s\S*$/) + 1) : full.length; // while streaming, never reveal a half-received word
        if (cur >= limit) {
          return cur;
        }

        let words = Math.min(10, 1 + Math.floor((limit - cur) / 50)); // bigger backlog, bigger steps
        const re = /\s*\S+/y;
        let i = cur;
        while (words-- > 0) {
          re.lastIndex = i;
          const m = re.exec(full);
          if (!m || re.lastIndex > limit) {
            i = limit;
            break;
          }

          i = re.lastIndex;
        }

        return i;
      });
    };

    raf = requestAnimationFrame(tick);

    return () => cancelAnimationFrame(raf);
  }, [caughtUp, streaming]);

  return { shown: full.slice(0, n), live: streaming || !caughtUp };
}

/** Renders model output as Markdown. Raw HTML in the text is not rendered (react-markdown escapes it). */
export const Markdown = memo(function Markdown({
  text,
  streaming = false,
  startAt,
  revealKey,
  mentions
}: {
  text: string;
  streaming?: boolean;
  startAt?: number;
  revealKey?: string;
  mentions?: Record<string, string>;
}) {
  const { shown: raw, live } = useReveal(text, streaming, startAt, revealKey);
  const shown = mentions ? raw.replace(/@([A-Za-z][\w-]*)/g, (m, name: string) => (mentions[name.toLowerCase()] ? `[${m}](${MENTION}${name})` : m)) : raw;
  const dark = useIsDark();
  const components = useMemo(() => makeComponents(dark, live, mentions), [dark, live, mentions]);

  return (
    <div class={'md select-text' + (live ? ' live' : '')}>
      <ReactMarkdown remarkPlugins={remark} rehypePlugins={live ? rehypeLive : undefined} components={components}>
        {shown}
      </ReactMarkdown>
    </div>
  );
});

/** Plain streaming text that fades in word by word at a steady pace, like the chat. Words already shown are not re-animated. */
export function FadeText({ text, streaming }: { text: string; streaming: boolean }) {
  const { shown, live } = useReveal(text, streaming);
  if (!live) {
    return <>{shown}</>;
  }

  return (
    <>
      {shown.split(/(\s+)/).map((w, i) =>
        /^\s*$/.test(w) ? (
          w
        ) : (
          <span key={i} class="tw">
            {w}
          </span>
        )
      )}
    </>
  );
}
