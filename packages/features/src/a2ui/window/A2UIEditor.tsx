import { api, ArtifactMeta, cn, SaveNotice, useArtifactSession, usePaneThreadId, VersionHistory } from '@mempengy/feature-api/renderer';
import { useEffect, useState } from 'react';
import { Code2, Eye } from 'lucide-react';

import { A2UISurfaceView } from './A2UISurfaceView';
import { type ArtifactVersion, copy } from '@mempengy/shared/feature-api/shared';
import { copy as a2uiCopy } from '@mempengy/shared/features/a2ui/copy';
import { useA2uiHistoryOpen } from './history-state';

type Mode = 'preview' | 'json';

const MODES = [
  { id: 'preview' as const, icon: Eye, label: () => copy.common.preview },
  { id: 'json' as const, icon: Code2, label: () => a2uiCopy.visual.json }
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

/** Standalone editor/viewer for `kind: 'a2ui'` artifacts. */
export function A2UIEditor({ docId }: { docId: number }) {
  const a2uiHistoryOpen = useA2uiHistoryOpen();
  const tid = usePaneThreadId();
  const showHistory = a2uiHistoryOpen.value;
  const session = useArtifactSession(tid, docId);
  const { artifact = null, draft = '', saving = false } = session?.state.value ?? {};
  const [mode, setMode] = useState<Mode>('preview');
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
    a2uiHistoryOpen.value = false;
  };

  return (
    <div className="relative flex h-full flex-col">
      <div className="flex h-9 shrink-0 items-center justify-between border-b bg-muted/30 px-3">
        <ModeToggle mode={mode} onMode={setMode} />
        <div className="flex min-w-0 flex-1 justify-end">
          {saving ? <span className="text-[11px] text-muted-foreground">{copy.common.saving}</span> : <ArtifactMeta docId={docId} align="end" />}
        </div>
      </div>

      <SaveNotice session={session} />
      <div className="scroll-y min-h-0 flex-1">
        {!artifact && <div className="py-10 text-center text-xs text-muted-foreground">{copy.common.loading}</div>}
        {artifact && mode === 'preview' && (
          <div className="mx-auto max-w-4xl p-5">
            <A2UISurfaceView code={draft} className="overflow-auto" />
          </div>
        )}
        {artifact && mode === 'json' && (
          <textarea
            value={draft}
            spellCheck={false}
            onChange={(e) => session?.edit((e.target as HTMLTextAreaElement).value)}
            className="h-full min-h-[300px] w-full resize-none bg-background p-4 font-mono text-xs outline-none"
          />
        )}
      </div>

      {showHistory && <VersionHistory versions={versions} onRestore={(versionId) => void restore(versionId)} onClose={() => (a2uiHistoryOpen.value = false)} />}
    </div>
  );
}
