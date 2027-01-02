import { api, ArtifactMeta, cn, SaveNotice, useArtifactSession, usePaneThreadId, VersionHistory } from '@mempengy/feature-api/renderer';
import { useEffect, useMemo, useState } from 'react';
import { Code2, Eye, Maximize2, Monitor, Smartphone, Tablet } from 'lucide-react';

import { buildMockupSrcDoc, HTML_VIEWPORT_WIDTH, type HtmlViewport } from '@mempengy/shared/features/html/common/html';
import { type ArtifactVersion, copy } from '@mempengy/shared/feature-api/shared';
import { useHtmlHistoryOpen } from './history-state';

const VIEWPORTS: { id: HtmlViewport; label: string; icon: typeof Monitor }[] = [
  { id: 'full', label: copy.common.full, icon: Maximize2 },
  { id: 'desktop', label: '1280', icon: Monitor },
  { id: 'tablet', label: '768', icon: Tablet },
  { id: 'mobile', label: '390', icon: Smartphone }
];

type Mode = 'preview' | 'code';

const MODES = [
  { id: 'preview' as const, icon: Eye, label: () => copy.common.preview },
  { id: 'code' as const, icon: Code2, label: () => copy.common.source }
];

function ModeToggle({ mode, onMode }: { mode: Mode; onMode: (mode: Mode) => void }) {
  return (
    <div className="flex items-center gap-1">
      {MODES.map(({ id, icon: Icon, label }) => (
        <button
          key={id}
          type="button"
          onClick={() => onMode(id)}
          className={cn(
            'inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
            mode === id ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
          )}
        >
          <Icon size={12} />
          {label()}
        </button>
      ))}
    </div>
  );
}

function ViewportPicker({ viewport, onViewport }: { viewport: HtmlViewport; onViewport: (viewport: HtmlViewport) => void }) {
  return (
    <div className="flex items-center gap-0.5 rounded-md border bg-background/60 p-0.5">
      {VIEWPORTS.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          type="button"
          title={label}
          onClick={() => onViewport(id)}
          className={cn(
            'inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors',
            viewport === id ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
          )}
        >
          <Icon size={11} />
          <span className="hidden sm:inline">{label}</span>
        </button>
      ))}
    </div>
  );
}

interface MockupProps {
  artifact: { id: number; version: number; title: string } | null;
  mode: Mode;
  draft: string;
  width: number | null | undefined;
  onEdit: (draft: string) => void;
}

/** The sandboxed page, or its source. */
function Mockup({ artifact, mode, draft, width, onEdit }: MockupProps) {
  const srcDoc = useMemo(() => buildMockupSrcDoc(draft), [draft]);

  return (
    <div className="min-h-0 flex-1 overflow-auto bg-muted/40">
      {!artifact && <div className="py-10 text-center text-xs text-muted-foreground">{copy.common.loading}</div>}
      {artifact && mode === 'preview' && (
        <div className={cn('flex h-full min-h-[300px] w-full justify-center', width ? 'p-4' : 'p-0')}>
          <iframe
            key={`${artifact.id}_${artifact.version}`}
            title={artifact.title}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            srcDoc={srcDoc}
            style={width ? { width: `${width}px`, maxWidth: '100%' } : { width: '100%' }}
            className={cn('h-full border-0 bg-paper', width && 'rounded-lg border shadow-md')}
          />
        </div>
      )}
      {artifact && mode === 'code' && (
        <textarea
          value={draft}
          spellCheck={false}
          onChange={(e) => onEdit((e.target as HTMLTextAreaElement).value)}
          className="h-full min-h-[300px] w-full resize-none bg-background p-4 font-mono text-xs outline-none"
        />
      )}
    </div>
  );
}

/**
 * Sandboxed HTML/CSS/SVG/JS mockup preview for `kind: 'html'` artifacts.
 * Renders inside `<iframe sandbox="allow-scripts">` (NO `allow-same-origin`) with an injected strict CSP
 * so untrusted markup cannot access the Electron app origin or reach the network.
 */
export function HtmlPreview({ docId }: { docId: number }) {
  const htmlHistoryOpen = useHtmlHistoryOpen();
  const tid = usePaneThreadId();
  const showHistory = htmlHistoryOpen.value;
  const session = useArtifactSession(tid, docId);
  const { artifact = null, draft = '', saving = false } = session?.state.value ?? {};
  const [mode, setMode] = useState<'preview' | 'code'>('preview');
  const [viewport, setViewport] = useState<HtmlViewport>('full');
  const [versions, setVersions] = useState<ArtifactVersion[]>([]);

  useEffect(() => {
    if (!tid || !showHistory) {
      return;
    }

    let dead = false;
    void api.artifacts.versions(tid, docId).then((loaded) => !dead && setVersions(loaded));

    return () => void (dead = true);
  }, [tid, docId, showHistory, artifact?.version]);

  const restore = async (versionId: number) => {
    await session?.restore(versionId);
    htmlHistoryOpen.value = false;
  };

  return (
    <div className="relative flex h-full flex-col">
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b bg-muted/30 px-3">
        <ModeToggle mode={mode} onMode={setMode} />

        {mode === 'preview' && <ViewportPicker viewport={viewport} onViewport={setViewport} />}

        <div className="flex min-w-0 flex-1 justify-end">
          {saving ? <span className="text-[11px] text-muted-foreground">{copy.common.saving}</span> : <ArtifactMeta docId={docId} align="end" />}
        </div>
      </div>

      <SaveNotice session={session} />
      <Mockup artifact={artifact} mode={mode} draft={draft} width={HTML_VIEWPORT_WIDTH[viewport]} onEdit={(next) => session?.edit(next)} />

      {showHistory && <VersionHistory versions={versions} onRestore={(versionId) => void restore(versionId)} onClose={() => (htmlHistoryOpen.value = false)} />}
    </div>
  );
}
