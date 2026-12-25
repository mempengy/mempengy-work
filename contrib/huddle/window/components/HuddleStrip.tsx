import { huddleDialog, huddleOf, huddlesByThread } from '../state';
import { isHuddleLive } from '../members';
import { HuddleDialog } from './HuddleDialog';
import { openTrace } from './huddle-messages';
import { HuddleRoster } from './HuddleRoster';
import { useEffect } from 'preact/hooks';
import { usePaneContext } from '../../../../src/feature-api/renderer';
import { loadHuddle } from '../api';

/** The faces of a running huddle, under the chat's header, and the dialog that starts one. */
export function HuddleStrip({ threadId, isRunning }: { threadId: string | null; isRunning: boolean }) {
  const roster = huddleOf(threadId);
  const isFocused = usePaneContext()?.isFocused ?? true;
  // The focused chat is loaded as it opens; one only shown beside it is loaded here.
  useEffect(() => {
    if (threadId && huddlesByThread.peek()[threadId] === undefined) {
      void loadHuddle(threadId);
    }
  }, [threadId]);

  return (
    <>
      {roster && isHuddleLive(threadId) && threadId && (
        <HuddleRoster
          threadId={threadId}
          info={roster}
          working={isRunning && roster.status !== 'paused'}
          onOpenMember={(member) => openTrace(member.threadId, member.name)}
        />
      )}
      <HuddleDialog
        open={isFocused && huddleDialog.value !== null}
        threadId={threadId}
        start={huddleDialog.value ?? undefined}
        onClose={() => (huddleDialog.value = null)}
      />
    </>
  );
}
