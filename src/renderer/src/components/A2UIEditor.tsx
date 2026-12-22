import { signal } from '@preact/signals';
import { ArtifactMeta } from './ArtifactMeta';
import { useEffect, useState } from 'preact/hooks';
import { Code2, Eye } from 'lucide-preact';
import { activeId } from '@/state';
import { useArtifactSession } from './use-artifact-session';
import { flushEditors } from './editor-state';
import { SaveNotice } from './SaveNotice';
import { A2UISurfaceView } from './A2UISurfaceView';
import type { ArtifactVersion } from '../../../shared/ipc';
import { cn } from '@/lib/utils';
import { api } from '@/api';
import { copy } from '../../../themes/active';

export const a2uiHistoryOpen = signal(false);

/** Download the active A2UI artifact as a .json file. */
export async function downloadA2UI(docId: number) {
  const id = activeId.value;
  if (!id) {
    return;
  }

  await flushEditors();
  const artifact = await api.artifacts.get(id, docId);
  if (!artifact) {
    return;
  }

  const url = URL.createObjectURL(new Blob([artifact.markdown], { type: 'application/json' }));
  const el = document.createElement('a');
  el.href = url;
  el.download = `${artifact.title.replace(/[^\w .-]+/g, '').trim() || 'visual'}.json`;
  el.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Standalone editor/viewer for `kind: 'a2ui'` artifacts. */
export function A2UIEditor({ docId }: { docId: number }) {
  const tid = activeId.value;
  const showHistory = a2uiHistoryOpen.value;
  const session = useArtifactSession(tid, docId);
  const { artifact = null, draft = '', saving = false } = session?.state.value ?? {};
  const [mode, setMode] = useState<'preview' | 'json'>('preview');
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
        <div class="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setMode('preview')}
            class={cn(
              'inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
              mode === 'preview' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <Eye size={12} />
            {copy.common.preview}
          </button>
          <button
            type="button"
            onClick={() => setMode('json')}
            class={cn(
              'inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
              mode === 'json' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <Code2 size={12} />
            {copy.editor.visual.json}
          </button>
        </div>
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

      {showHistory && (
        <div class="absolute inset-y-0 right-0 z-20 flex w-64 flex-col border-l bg-background shadow-lg">
          <div class="flex items-center justify-between border-b px-3 py-2 text-xs font-medium">
            <span>{copy.common.history.title}</span>
            <button type="button" class="cursor-pointer text-muted-foreground hover:text-foreground" onClick={() => (a2uiHistoryOpen.value = false)}>
              {copy.common.close}
            </button>
          </div>
          <div class="scroll-y flex-1 p-2 space-y-1">
            {versions.length === 0 && <div class="p-2 text-xs text-muted-foreground">{copy.common.history.none}</div>}
            {versions.map((version) => (
              <button
                key={version.id}
                type="button"
                onClick={() => void restore(version.id)}
                class="flex w-full cursor-pointer flex-col rounded-md px-2.5 py-2 text-left text-xs hover:bg-accent"
              >
                <span class="font-medium">{copy.common.versionN(version.version)}</span>
                <span class="text-[11px] text-muted-foreground">{new Date(version.at).toLocaleString()}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
