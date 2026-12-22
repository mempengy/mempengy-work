import { huddle, huddleDialog } from '../state';
import { isHuddleLive } from '../members';
import { HuddleDialog } from './HuddleDialog';
import { openTrace } from './huddle-messages';
import { HuddleRoster } from './HuddleRoster';

/** The faces of a running huddle, under the chat's header, and the dialog that starts one. */
export function HuddleStrip({ threadId, isRunning }: { threadId: string | null; isRunning: boolean }) {
  const roster = huddle.value;

  return (
    <>
      {roster && isHuddleLive() && threadId && (
        <HuddleRoster
          threadId={threadId}
          info={roster}
          working={isRunning && roster.status !== 'paused'}
          onOpenMember={(member) => openTrace(member.threadId, member.name)}
        />
      )}
      <HuddleDialog
        open={huddleDialog.value !== null}
        threadId={threadId}
        start={huddleDialog.value ?? undefined}
        onClose={() => (huddleDialog.value = null)}
      />
    </>
  );
}
