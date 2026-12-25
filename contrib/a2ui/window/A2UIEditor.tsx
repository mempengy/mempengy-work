import { ArtifactMeta } from '../../../src/renderer/src/components/ArtifactMeta';
import { useEffect, useState } from 'preact/hooks';
import { Code2, Eye } from 'lucide-preact';

import { useArtifactSession } from '../../../src/renderer/src/components/use-artifact-session';
import { VersionHistory } from '../../../src/renderer/src/components/version-history';
import { SaveNotice } from '../../../src/renderer/src/components/SaveNotice';
import { A2UISurfaceView } from '../../../src/renderer/src/components/A2UISurfaceView';
import type { ArtifactVersion } from '../../../src/shared/ipc';
import { cn } from '../../../src/renderer/src/lib/utils';
import { api } from '../../../src/renderer/src/api';
import { copy } from '../../../src/themes/active';
import { usePaneThreadId } from '../../../src/renderer/src/pane-context';
import { useA2uiHistoryOpen } from './history-state';

type Mode = 'preview' | 'json';

const MODES = [
  { id: 'preview' as const, icon: Eye, label: () => copy.common.preview },
  { id: 'json' as const, icon: Code2, label: () => copy.editor.visual.json }
];

function ModeToggle({ mode, onMode }: { mode: Mode; onMode: (mode: Mode) => void }) {
  return (
    <div class="flex items-center gap-1">
      {MODES.map(({ id, icon: Icon, label }) => (
        <button
          key={id}
          type="button"
          onClick={() => onMode(id)}
          class={cn(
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
    <div class="relative flex h-full flex-col">
      <div class="flex h-9 shrink-0 items-center justify-between border-b bg-muted/30 px-3">
        <ModeToggle mode={mode} onMode={setMode} />
        <div class="flex min-w-0 flex-1 justify-end">
          {saving ? <span class="text-[11px] text-muted-foreground">{copy.common.saving}</span> : <ArtifactMeta docId={docId} align="end" />}
        </div>
      </div>

      <SaveNotice session={session} />
      <div class="scroll-y min-h-0 flex-1">
        {!artifact && <div class="py-10 text-center text-xs text-muted-foreground">{copy.common.loading}</div>}
        {artifact && mode === 'preview' && (
          <div class="mx-auto max-w-4xl p-5">
            <A2UISurfaceView code={draft} className="overflow-auto" />
          </div>
        )}
        {artifact && mode === 'json' && (
          <textarea
            value={draft}
            spellcheck={false}
            onInput={(e) => session?.edit((e.target as HTMLTextAreaElement).value)}
            class="h-full min-h-[300px] w-full resize-none bg-background p-4 font-mono text-xs outline-none"
          />
        )}
      </div>

      {showHistory && <VersionHistory versions={versions} onRestore={(versionId) => void restore(versionId)} onClose={() => (a2uiHistoryOpen.value = false)} />}
    </div>
  );
}
