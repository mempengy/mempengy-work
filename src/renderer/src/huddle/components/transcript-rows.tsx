import type { ComponentChildren } from 'preact';
import type { Block } from '../../../../shared/transcript';
import { huddleNoteText, isHuddleLine } from '../../../../shared/huddle/lines';
import { copy } from '../../../../themes/active';
import type { RowMarks } from '../../chat-slots';
import type { HuddleStats } from '../rows';
import { HuddleMarker, HuddleMessage, HuddleNote, HuddleRosterLine, MESSAGE_BODY, MODERATOR_ROW, ModeratorAvatar, ModeratorName } from './huddle-messages';

/** The rows of a transcript that are the huddle's. */
export function drawHuddleRow(block: Block, marks: RowMarks, keepsLines: boolean): ComponentChildren | undefined {
  if (block.kind === 'huddle_post') {
    return <HuddleMessage b={block} continued={marks.isContinued} />;
  }

  if (block.kind === 'huddle_roster') {
    return <HuddleRosterLine b={block} />;
  }

  if (block.kind === 'huddle_stopped') {
    return <div class="py-1 text-[13px] text-muted-foreground">{copy.huddle.replying.stopped(block.names)}</div>;
  }

  if (block.kind === 'huddle_marker') {
    return <HuddleMarker b={block} stats={marks.note as HuddleStats | undefined} />;
  }

  // An expert's own trace is its whole conversation: the huddle's messages to it are what it answers, so they stay messages.
  if (block.kind === 'user' && !keepsLines && isHuddleLine(block.text)) {
    return <HuddleNote text={huddleNoteText(block.text)} />;
  }

  return undefined;
}

/** During a huddle the facilitator's words are a message like any member's. */
export function ModeratorFrame({
  block,
  isContinued,
  children
}: {
  block: Extract<Block, { kind: 'text' }>;
  isContinued: boolean;
  children: ComponentChildren;
}) {
  if (!block.inHuddle) {
    return <>{children}</>;
  }

  return (
    <div class={MODERATOR_ROW}>
      {isContinued ? <span class="w-8 shrink-0" /> : <ModeratorAvatar size={32} />}
      <div class="min-w-0 flex-1">
        {!isContinued && <ModeratorName />}
        <div class={MESSAGE_BODY}>{children}</div>
      </div>
    </div>
  );
}
