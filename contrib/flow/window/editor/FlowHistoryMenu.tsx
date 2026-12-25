import { useEffect, useState } from 'preact/hooks';
import { api } from '../../../../src/renderer/src/api';

import type { ArtifactVersion } from '../../../../src/shared/ipc';
import { copy } from '../../../../src/themes/active';
import type { ArtifactSession } from '../../../../src/renderer/src/components/artifact-session';
import { artifactTick } from '../../../../src/renderer/src/components/editor-state';
import { useAnimatedPresence } from '../../../../src/renderer/src/components/ui/motion';
import { usePaneThreadId } from '../../../../src/renderer/src/pane-context';
import { useFlowHistoryOpen } from '../history-state';

const ago = (time: number) => new Date(time).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** The earlier versions of the diagram, over the canvas, to go back to one. */
export function FlowHistoryMenu({ session, docId }: { session: ArtifactSession | null; docId: number }) {
  const flowHistoryOpen = useFlowHistoryOpen();
  const id = usePaneThreadId();
  const tick = artifactTick.value;
  const [versions, setVersions] = useState<ArtifactVersion[]>([]);

  useEffect(() => {
    if (flowHistoryOpen.value && id) {
      void api.artifacts.versions(id, docId).then(setVersions);
    }
    // oxlint-disable-next-line react/exhaustive-deps -- the signal is a real trigger: opening history reloads the list
  }, [flowHistoryOpen.value, id, docId, tick]);

  const historyPresence = useAnimatedPresence(flowHistoryOpen.value);
  if (!historyPresence.mounted) {
    return null;
  }

  return (
    <div
      data-state={historyPresence.state}
      data-side="bottom"
      onAnimationEnd={historyPresence.onAnimationEnd}
      class="popover-motion absolute right-3 top-10 z-20 w-64 origin-top-right rounded-lg border bg-popover p-1 shadow-lg"
    >
      <div class="px-2 py-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{copy.common.history.earlier}</div>
      {versions.length === 0 && <div class="px-2 py-2 text-xs text-muted-foreground">{copy.common.history.none}</div>}
      <div class="max-h-64 overflow-auto">
        {versions.map((version) => (
          <button
            key={version.id}
            class="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
            onClick={async () => {
              await session?.restore(version.id);
              flowHistoryOpen.value = false;
            }}
          >
            <span>{copy.common.versionN(version.version)}</span>
            <span class="text-muted-foreground">{ago(version.at)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
