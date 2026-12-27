import type { ComponentChildren } from 'preact';
import { huddleBlockOf } from '@mempengy/shared/features/huddle/common/blocks';
import type { Block } from '@mempengy/shared/feature-api/shared';
import { HUDDLE_FEATURE } from '@mempengy/shared/features/huddle/common/events';
import type { RowMarks } from '@mempengy/feature-api/renderer';
import type { HuddleStats } from '../rows';
import { HuddleMarker, HuddleMessage, HuddleRosterLine, MESSAGE_BODY, MODERATOR_ROW, ModeratorAvatar, ModeratorName } from './huddle-messages';
import { huddleCopy } from '@mempengy/shared/features/huddle/copy';

/** The rows of a transcript that are the huddle's. */
export function drawHuddleRow(row: Block, marks: RowMarks): ComponentChildren | undefined {
  const block = huddleBlockOf(row);
  if (block?.kind === 'huddle_post') {
    return <HuddleMessage b={block} continued={marks.isContinued} replyQuote={marks.replyQuote} />;
  }

  if (block?.kind === 'huddle_roster') {
    return <HuddleRosterLine b={block} />;
  }

  if (block?.kind === 'huddle_stopped') {
    return <div class="py-1 text-[13px] text-muted-foreground">{huddleCopy.replying.stopped(block.names)}</div>;
  }

  if (block?.kind === 'huddle_marker') {
    return <HuddleMarker b={block} stats={marks.note as HuddleStats | undefined} />;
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
  if (block.inFeature !== HUDDLE_FEATURE) {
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
