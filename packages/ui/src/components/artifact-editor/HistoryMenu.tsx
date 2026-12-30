import { useEffect, useState } from 'react';
import { api } from '@/api';
import { cn } from '@/lib/utils';
import { actorName } from '@/state';
import type { ArtifactVersion } from '@mempengy/shared/ipc';
import { copy } from '@mempengy/themes/active';
import { ActorMark } from '../../actors/ActorMark';
import { ProfilePopover, profileForActor } from '../../actors/ProfilePopover';
import { artifactTick } from '../editor-state';
import { useAnimatedPresence } from '../ui/motion';
import { usePaneView } from '@/components/pane-view';

const ago = (time: number) => new Date(time).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** The earlier versions of the document, to go back to one. */
type Props = { id: string | null; docId: number; isReadOnly: boolean; onRestore: (versionId: number) => Promise<void> };

export function HistoryMenu({ id, docId, isReadOnly, onRestore }: Props) {
  const { historyOpen } = usePaneView();
  const tick = artifactTick.value;
  const [versions, setVersions] = useState<ArtifactVersion[] | null>(null); // null while they load

  useEffect(() => {
    if (historyOpen.value && id) {
      void api.artifacts.versions(id, docId).then(setVersions);
    }
    // oxlint-disable-next-line react/exhaustive-deps -- the signal is a real trigger: opening history reloads the list
  }, [historyOpen.value, id, docId, tick]);

  // Another document's versions are not shown while this one's load.
  useEffect(() => setVersions(null), [id, docId]);

  const historyPresence = useAnimatedPresence(historyOpen.value);
  if (!historyPresence.mounted) {
    return null;
  }

  return (
    <div
      data-popover="history"
      data-state={historyPresence.state}
      data-side="bottom"
      onAnimationEnd={historyPresence.onAnimationEnd}
      className="popover-motion absolute right-3 top-2 z-[46] w-64 origin-top-right rounded-lg border bg-popover p-1 shadow-popover"
    >
      <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">{copy.common.history.earlier}</div>
      {versions?.length === 0 && <div className="px-2 py-2 text-xs text-muted-foreground">{copy.common.history.none}</div>}
      <div className="max-h-64 overflow-auto">
        {versions?.map((version) => (
          <div
            key={version.id}
            className={cn(
              'flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent',
              isReadOnly && 'opacity-50'
            )}
          >
            <button type="button" className="flex-1 text-left disabled:opacity-50" disabled={isReadOnly} onClick={() => void onRestore(version.id)}>
              {copy.common.versionN(version.version)}
            </button>
            <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
              <ProfilePopover profile={profileForActor(version.actor, id)} className="flex items-center gap-1 hover:text-foreground">
                <ActorMark actor={version.actor} size={14} />
                {actorName(version.actor)}
              </ProfilePopover>{' '}
              · {ago(version.at)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
