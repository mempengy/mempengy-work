import type mermaidLibrary from 'mermaid';
import { useEffect, useState } from 'react';
import { Check, Code2, Copy, Eye } from 'lucide-react';
import { errorMessage } from '@mempengy/shared/errors';
import { Button } from './ui/button';
import { copy } from '@mempengy/themes/active';

const SVG_CACHE_LIMIT = 80;
const svgCache = new Map<string, string>();
const cacheSvg = (key: string, svg: string) => {
  if (svgCache.has(key)) {
    svgCache.delete(key);
  } else if (svgCache.size >= SVG_CACHE_LIMIT) {
    const oldest = svgCache.keys().next().value;
    if (oldest !== undefined) {
      svgCache.delete(oldest);
    }
  }

  svgCache.set(key, svg);
};

let seq = 0;
let lastTheme: string | null = null;
let mermaidMod: Promise<typeof mermaidLibrary> | null = null;

const loadMermaid = () => {
  if (!mermaidMod) {
    mermaidMod = import('mermaid').then((module) => module.default);
  }

  return mermaidMod;
};

function Rendered({ svg }: { svg: string | null }) {
  if (!svg) {
    return <div className="flex h-24 items-center justify-center text-xs text-muted-foreground">{copy.editor.mermaid.rendering}</div>;
  }

  return <div className="flex w-full justify-center overflow-x-auto p-4 [&_svg]:h-auto [&_svg]:max-w-full" dangerouslySetInnerHTML={{ __html: svg }} />;
}

async function renderDiagram(source: string, theme: 'dark' | 'default') {
  const mermaid = await loadMermaid();
  if (lastTheme !== theme) {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme,
      flowchart: { curve: 'basis' },
      fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', system-ui, sans-serif"
    });
    lastTheme = theme;
  }

  const id = `pengy-mmd-${++seq}`;
  const { svg: out } = await mermaid.render(id, source);
  // Clean up any leftover temp container mermaid may leave on parse failure.
  document.getElementById(`d${id}`)?.remove();

  return out;
}

/** The diagram as SVG, or why it could not be drawn. */
function useMermaidSvg(trimmed: string, theme: 'dark' | 'default') {
  const cacheKey = `${theme}::${trimmed}`;
  const [svg, setSvg] = useState<string | null>(() => svgCache.get(cacheKey) ?? null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!trimmed) {
      setSvg(null);
      setError(null);

      return;
    }

    const hit = svgCache.get(cacheKey);
    if (hit) {
      cacheSvg(cacheKey, hit); // refresh LRU position
      setSvg(hit);
      setError(null);

      return;
    }

    let dead = false;
    void (async () => {
      try {
        const out = await renderDiagram(trimmed, theme);
        if (dead) {
          return;
        }

        cacheSvg(cacheKey, out);
        setSvg(out);
        setError(null);
      } catch (e) {
        if (dead) {
          return;
        }

        setError(errorMessage(e).split('\n')[0] || copy.editor.mermaid.failed);
        setSvg(null);
      }
    })();

    return () => {
      dead = true;
    };
  }, [cacheKey, theme, trimmed]);

  return { svg, error };
}

/**
 * Renders a fenced Mermaid diagram as inline SVG (lazy-loaded, strict security).
 * Caches rendered output by theme + source so unrelated edits in the document never re-layout.
 */
export function MermaidDiagram({ code, dark }: { code: string; dark: boolean }) {
  const trimmed = code.trim();
  const theme = dark ? 'dark' : 'default';
  const { svg, error } = useMermaidSvg(trimmed, theme);
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);

  const copySvg = async () => {
    if (!svg) {
      return;
    }

    await navigator.clipboard.writeText(svg).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="my-2 w-full overflow-hidden rounded-lg border bg-card" contentEditable={false}>
      <div className="flex items-center justify-between border-b bg-muted/40 px-3 py-1.5">
        <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{copy.editor.mermaid.label}</span>
        <div className="flex items-center gap-1">
          {svg && (
            <Button variant="ghost" size="xs" onClick={() => void copySvg()} title={copy.editor.mermaid.copySvg}>
              {copied ? <Check size={11} /> : <Copy size={11} />}
              {copied ? copy.common.copied : copy.editor.mermaid.svg}
            </Button>
          )}
          <Button
            variant="ghost"
            size="xs"
            className={showSource ? 'bg-accent text-foreground' : ''}
            onClick={() => setShowSource((isShown) => !isShown)}
            title={showSource ? copy.editor.mermaid.showDiagram : copy.editor.mermaid.showSource}
          >
            {showSource ? <Eye size={11} /> : <Code2 size={11} />}
            {showSource ? copy.common.previewTab : copy.common.sourceTab}
          </Button>
        </div>
      </div>
      {showSource || error ? (
        <div className="p-3">
          {error && <div className="mb-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive">{error}</div>}
          <pre className="max-h-72 overflow-auto rounded-md bg-muted/50 p-2.5 font-mono text-[11px] leading-5 text-foreground select-text">
            <code>{trimmed}</code>
          </pre>
        </div>
      ) : (
        <Rendered svg={svg} />
      )}
    </div>
  );
}
