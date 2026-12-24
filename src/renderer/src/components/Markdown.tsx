import type commonHighlighter from 'highlight.js/lib/common';
import { signal } from '@preact/signals';
import { Check, Copy } from 'lucide-preact';
import type { ComponentChildren, ComponentProps, JSX } from 'preact';
import { memo } from 'preact/compat';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { remarkArtifactLinks } from '../../../shared/inline-artifact-links';
import { linkMentions } from '../../../shared/comment-rules';
import { splitFreshWords } from '@/lib/fresh-words';
import { splitMarkdown } from '@/lib/markdown-pieces';
import { MermaidDiagram } from './MermaidDiagram';
import { ArtifactLink } from './ArtifactLink';
import { ProfilePopover, profileForName } from '../actors/ProfilePopover';
import type { ArtifactKind } from '../../../shared/ipc';
import { copy as catalog } from '../../../themes/active';

/** A node of the HTML syntax tree react-markdown builds, as far as this file reads it. */
interface HastNode {
  type?: string;
  tagName?: string;
  value?: unknown;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

type LinkElementProps = Record<string, unknown> & { node?: HastNode };

const textFromChildren = (children: unknown): string => {
  if (typeof children === 'string') {
    return children;
  }

  if (Array.isArray(children)) {
    return children.map(textFromChildren).join('');
  }

  const nested = (children as { props?: { children?: unknown } } | null | undefined)?.props?.children;
  if (nested !== undefined) {
    return textFromChildren(nested);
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
    void import('highlight.js/lib/common').then((library) => (hljsLoaded.value = library.default));
  }

  return hljsLoaded.value;
}

function PreBlock({ code, lang, children, ...preProps }: JSX.IntrinsicElements['pre'] & { code: string; lang?: string; children?: ComponentChildren }) {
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
        <pre {...preProps} class="!m-0 !rounded-none !border-0 !bg-transparent">
          {highlighted ? <code class="hljs" dangerouslySetInnerHTML={{ __html: highlighted }} /> : children}
        </pre>
      </div>
    );
  }

  return (
    <div class="group/code relative my-3">
      <pre {...preProps} class="!my-0 pr-10">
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

function toClassList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(String);
  }

  return typeof value === 'string' ? value.split(/\s+/) : [];
}

const makeComponents = (dark: boolean, live: boolean, mentions?: Record<string, string>) => ({
  // Links leave the app (the main process hands them to the system browser). Only the safe schemes survive urlTransform.
  // A "@Name" of a huddle member is written as a link to #mention:Name, and drawn in that member's colour.
  a: ({ node: _n, ...anchorProps }: ComponentProps<'a'> & { node?: unknown }) => {
    const name = typeof anchorProps.href === 'string' && anchorProps.href.startsWith(MENTION) ? anchorProps.href.slice(MENTION.length) : null;
    if (name !== null) {
      const decodedName = decodeURIComponent(name);
      const profile = profileForName(decodedName);
      const color = mentions?.[decodedName.toLowerCase()] ?? profile?.color;
      if (profile) {
        return (
          <ProfilePopover profile={profile} class="inline font-semibold no-underline">
            <span class="hover:underline" style={{ color }}>
              {anchorProps.children}
            </span>
          </ProfilePopover>
        );
      }

      return <span style={{ color, fontWeight: 600 }}>{anchorProps.children}</span>;
    }

    return <a {...anchorProps} target="_blank" rel="noreferrer noopener" />;
  },
  'pengy-artifact-link': ({ node, ...linkProps }: LinkElementProps) => {
    const props = node?.properties ?? linkProps;

    return (
      <ArtifactLink
        artifactId={Number(props['data-artifact-id'])}
        kind={props['data-artifact-kind'] as ArtifactKind}
        title={props['data-artifact-title'] as string | undefined}
      />
    );
  },
  // Wide tables scroll instead of stretching the chat.
  table: ({ node: _n, ...tableProps }: ComponentProps<'table'> & { node?: unknown }) => (
    <div class="md-table">
      <table {...tableProps} />
    </div>
  ),
  // Render fenced ```mermaid inline once streaming completes (avoid flashing parse errors mid-stream).
  pre: ({ node, children, ...preProps }: ComponentProps<'pre'> & { node?: HastNode }) => {
    const codeNode = node?.children?.[0];
    const cls = codeNode?.properties?.className;
    const clsList = toClassList(cls);
    const lang = clsList.find((className) => className.startsWith('language-'))?.slice('language-'.length);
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
      <PreBlock code={raw} lang={lang} {...(preProps as Omit<JSX.IntrinsicElements['pre'], 'lang'>)}>
        {children}
      </PreBlock>
    );
  }
});

/** One <span class="tok"> per word; the white space between stays plain text. */
function toTokens(text: string): HastNode[] {
  return text
    .split(/(\s+)/)
    .filter(Boolean)
    .map((part) =>
      /^\s+$/.test(part)
        ? { type: 'text', value: part }
        : { type: 'element', tagName: 'span', properties: { className: ['tok'] }, children: [{ type: 'text', value: part }] }
    );
}

/** Wraps every word of prose in <span class="tok">, so words that appear later can fade in. Code is left alone. */
function fadeWords() {
  const walk = (node: HastNode) => {
    if (!node.children || node.tagName === 'pre' || node.tagName === 'code') {
      return;
    }

    const out: HastNode[] = [];
    for (const child of node.children) {
      if (child.type === 'text') {
        out.push(...toTokens(String(child.value)));
      } else {
        walk(child);
        out.push(child);
      }
    }

    node.children = out;
  };

  return (tree: HastNode) => walk(tree);
}

const rehypeLive = [fadeWords];

/**
 * Smooths a bursty token stream: words are released at a steady pace (faster when the backlog grows), only whole
 * words, so each one can fade in. A message that is already complete on mount is shown at once.
 */
/** How much of each keyed message has been revealed, so a message that replaces a draft can carry on from where the draft got to. */
export const revealed = new Map<string, number>();

export function useReveal(full: string, streaming: boolean, startAt?: number, key?: string) {
  const [count, setCount] = useState(startAt ?? (streaming ? 0 : full.length));
  useEffect(() => {
    if (key) {
      revealed.set(key, count);
    }
  }, [key, count]);
  const latest = useRef({ full, streaming });
  latest.current = { full, streaming };
  const caughtUp = count >= full.length;
  useEffect(() => {
    if (caughtUp && !streaming) {
      return;
    }

    let raf = 0;
    let last = 0;
    const tick = (time: number) => {
      raf = requestAnimationFrame(tick);
      if (time - last < 40) {
        return;
      } // ~25 releases a second

      last = time;
      const { full, streaming } = latest.current;
      setCount((cur) => {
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
          const match = re.exec(full);
          if (!match || re.lastIndex > limit) {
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

  return { shown: full.slice(0, count), live: streaming || !caughtUp };
}

type MarkdownComponents = ReturnType<typeof makeComponents>;

/** One top-level piece of a reply. A finished piece keeps its text, so it is not parsed again while later words arrive. */
const MarkdownPiece = memo(function MarkdownPiece({ text, live, components }: { text: string; live: boolean; components: MarkdownComponents }) {
  return (
    <ReactMarkdown remarkPlugins={remark} rehypePlugins={live ? rehypeLive : undefined} components={components}>
      {text}
    </ReactMarkdown>
  );
});

/**
 * Renders model output as Markdown. Raw HTML in the text is not rendered (react-markdown escapes it). The text is drawn in
 * top-level pieces: while it streams, only the last pieces are parsed again and have their words wrapped to fade in.
 */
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
  const shown = mentions ? linkMentions(raw, Object.keys(mentions)) : raw;
  const dark = useIsDark();
  const settledComponents = useMemo(() => makeComponents(dark, false, mentions), [dark, mentions]);
  const liveComponents = useMemo(() => makeComponents(dark, true, mentions), [dark, mentions]);
  const pieces = useMemo(() => splitMarkdown(shown), [shown]);
  const lastIndex = pieces.length - 1;

  return (
    <div class={`md select-text${live ? ' live' : ''}`}>
      {pieces.map((piece, i) => {
        // The piece before the last is still live too, so its newest words finish fading in when the next piece begins.
        const isLivePiece = live && i >= lastIndex - 1;

        return <MarkdownPiece key={i} text={piece} live={isLivePiece} components={isLivePiece ? liveComponents : settledComponents} />;
      })}
    </div>
  );
});

/** More words than can arrive while one is still fading in (the reveal above gives at most 10, about 25 times a second). */
const FADING_WORDS = 120;

/**
 * Plain streaming text that fades in word by word at a steady pace, like the chat. Words already shown are not re-animated.
 * What is there when it is first drawn is shown at once. Only the newest words are elements of their own, however long the text.
 */
export function FadeText({ text, streaming }: { text: string; streaming: boolean }) {
  const { shown, live } = useReveal(text, streaming, text.length);
  if (!live) {
    return <>{shown}</>;
  }

  const { settled, words, trailing } = splitFreshWords(shown, FADING_WORDS);

  return (
    <>
      {settled}
      {words.map((word) => (
        <span key={word.offset} class="tw">
          {word.text}
        </span>
      ))}
      {trailing}
    </>
  );
}
