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
  windows: WorkedWindow[];
  /** The row is part of the turn that is under way, or the latest one. */
  isInLastTurn: boolean;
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

export interface WorkedWindow {
  windowId: number;
  bundleId: string;
  image?: string;
}

/** The windows each turn worked in, keyed by the id of the last call in it, with the newest screenshot of each. */
function findWorkedWindows(blocks: Block[]) {
  const worked = new Map<number, WorkedWindow>();
  let turn = new Map<number, WorkedWindow & { blockId: number }>();
  const flush = () => {
    for (const { blockId, ...window } of turn.values()) {
      worked.set(blockId, window);
    }

    turn = new Map();
  };

  for (const block of blocks) {
    if (block.kind === 'user') {
      flush();
    } else if (block.kind === 'tool' && block.name.startsWith('computer_')) {
      const { window: windowId, app } = block.args;
      if (typeof windowId === 'number' && typeof app === 'string') {
        turn.set(windowId, { windowId, bundleId: app, image: block.image ?? turn.get(windowId)?.image, blockId: block.id });
      }
    }
  }

  flush();

  return worked;
}

/** The windows a row's turn worked in, when the row holds the last call for them. */
function windowsOfRow(item: Item, worked: Map<number, WorkedWindow>): WorkedWindow[] {
  const blocks = item.kind === 'group' ? item.items : [item.b];

  return blocks.flatMap((block) => worked.get(block.id) ?? []);
}

/** Says of each row's block, in order, whether it belongs to the latest turn. */
function createTurnMarker(blocks: Block[]) {
  const lastUserId = [...blocks].reverse().find((block) => block.kind === 'user')?.id;
  let isInLastTurn = lastUserId === undefined;

  return (item: Item): boolean => {
    if (item.kind === 'block' && item.b.kind === 'user') {
      isInLastTurn = item.b.id === lastUserId;
    }

    return isInLastTurn;
  };
}

export function prepareRows(blocks: Block[], keepsLines: boolean) {
  const users = blocks.filter((block) => block.kind === 'user').length;
  const mark = chatSlots.transcript?.createMarker(keepsLines);
  const rows: PreparedRow[] = [];
  const worked = findWorkedWindows(blocks);
  const markTurn = createTurnMarker(blocks);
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

    rows.push({
      key: it.kind === 'block' ? it.b.id : it.id,
      it,
      userIdx,
      sideChatIndex,
      sideChatLabel,
      marks: mark?.(it) ?? {},
      windows: windowsOfRow(it, worked),
      isInLastTurn: markTurn(it)
    });
  }

  return { rows, turnEnds: findTurnEnds(blocks), lastPlanId: [...blocks].reverse().find((block) => block.kind === 'plan')?.id };
}
