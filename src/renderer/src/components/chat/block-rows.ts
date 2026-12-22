import { chatSlots, type RowMarks } from '@/chat-slots';
import { groupBlocks, type Item } from '@/groups';
import type { Block } from '../../../../shared/transcript';
import { copy } from '../../../../themes/active';

/** Turns a transcript's blocks into the rows that are drawn. */

export interface PreparedRow {
  key: number;
  it: Item;
  userIdx: number;
  sideChatIndex: number | undefined;
  sideChatLabel: string;
  marks: RowMarks;
}

export interface TurnEnd {
  text: string;
  at?: number;
}

/** The last text of each turn, keyed by its id, holding the whole turn's words. */
function findTurnEnds(blocks: Block[]) {
  const ends = new Map<number, TurnEnd>();
  let texts: Extract<Block, { kind: 'text' }>[] = [];
  const flush = () => {
    const last = texts[texts.length - 1];
    if (last) {
      ends.set(last.id, { text: texts.map((block) => block.text).join('\n\n'), at: last.at });
    }

    texts = [];
  };

  for (const block of blocks) {
    if (block.kind === 'user') {
      flush();
    } else if (block.kind === 'text') {
      texts.push(block);
    }
  }

  flush();

  return ends;
}

export function prepareRows(blocks: Block[], keepsLines: boolean) {
  const users = blocks.filter((block) => block.kind === 'user').length;
  const mark = chatSlots.transcript?.createMarker(keepsLines);
  const rows: PreparedRow[] = [];
  let userIdx = -1;
  for (const it of groupBlocks(blocks)) {
    if (it.kind === 'block' && it.b.kind === 'approval' && it.b.status === 'approved') {
      continue;
    }

    const sideChatIndex = userIdx >= 0 && userIdx < users - 1 ? userIdx + 1 : undefined;
    const sideChatLabel = sideChatIndex === undefined ? copy.chat.history.label : copy.chat.history.sideResponse(sideChatIndex);
    if (it.kind === 'block' && it.b.kind === 'user') {
      userIdx++;
    }

    rows.push({ key: it.kind === 'block' ? it.b.id : it.id, it, userIdx, sideChatIndex, sideChatLabel, marks: mark?.(it) ?? {} });
  }

  return { rows, turnEnds: findTurnEnds(blocks), lastPlanId: [...blocks].reverse().find((block) => block.kind === 'plan')?.id };
}
