import { chatSlots, type ReplyQuoteInfo, type RowMarks } from '@/chat-slots';
import { groupBlocks, type Item } from '@/groups';
import type { Block } from '../../../../shared/transcript';
import { tabOf } from '../../../../shared/browser';
import { copy } from '../../../../themes/active';

/** Turns a transcript's blocks into the rows that are drawn. */

export interface PreparedRow {
  key: number;
  it: Item;
  userIdx: number;
  sideChatIndex: number | undefined;
  sideChatLabel: string;
  marks: RowMarks;
  worked: Worked[];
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
    if (block.kind === 'user' || block.kind === 'wake') {
      flush();
    } else if (block.kind === 'text') {
      texts.push(block);
    }
  }

  flush();

  return ends;
}

/** What a turn's agent worked in: an app's window, or a browser tab. */
export type Worked = { key: string; image?: string; imageBlockId?: number } & (
  { kind: 'window'; windowId: number; bundleId: string } | { kind: 'tab'; tabId: string }
);

/** What a tool call worked in, when it did. */
function workedIn(block: Block): Worked | undefined {
  if (block.kind !== 'tool') {
    return undefined;
  }

  const { window: windowId, app } = block.args;
  if (block.name.startsWith('computer_') && typeof windowId === 'number' && typeof app === 'string') {
    return { kind: 'window', key: `window:${windowId}`, windowId, bundleId: app, image: block.image };
  }

  const tabId = block.name.startsWith('browser_') ? tabOf(block.output) : undefined;

  return tabId ? { kind: 'tab', key: `tab:${tabId}`, tabId, image: block.image } : undefined;
}

/** What each turn worked in, keyed by the id of the last call for it, with the newest screenshot of each. */
function findWorked(blocks: Block[]) {
  const worked = new Map<number, Worked>();
  let turn = new Map<string, Worked & { blockId: number }>();
  const flush = () => {
    for (const { blockId, ...target } of turn.values()) {
      worked.set(blockId, target);
    }

    turn = new Map();
  };

  for (const block of blocks) {
    const target = workedIn(block);
    if (block.kind === 'user' || block.kind === 'wake') {
      flush();
    } else if (target) {
      const earlier = turn.get(target.key);
      const shot = target.image ? { image: target.image, imageBlockId: block.id } : { image: earlier?.image, imageBlockId: earlier?.imageBlockId };
      turn.set(target.key, { ...target, ...shot, blockId: block.id });
    }
  }

  flush();

  return worked;
}

/** What a row's turn worked in, when the row holds the last call for it. */
function workedOfRow(item: Item, worked: Map<number, Worked>): Worked[] {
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

/** What the feature says of a row, with the quote of its block. A group of tool calls has none. */
function marksOf(item: Item, mark?: (item: Item) => RowMarks, quotes?: Map<number, ReplyQuoteInfo>): RowMarks {
  const marks = mark?.(item) ?? {};
  const replyQuote = item.kind === 'block' ? quotes?.get(item.b.id) : undefined;

  return replyQuote ? { ...marks, replyQuote } : marks;
}

export function prepareRows(blocks: Block[], keepsLines: boolean, replyQuotes?: Map<number, ReplyQuoteInfo>) {
  const users = blocks.filter((block) => block.kind === 'user').length;
  const mark = chatSlots.transcript?.createMarker(keepsLines);
  const rows: PreparedRow[] = [];
  const worked = findWorked(blocks);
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
      marks: marksOf(it, mark, replyQuotes),
      worked: workedOfRow(it, worked),
      isInLastTurn: markTurn(it)
    });
  }

  return { rows, turnEnds: findTurnEnds(blocks), lastPlanId: [...blocks].reverse().find((block) => block.kind === 'plan')?.id };
}

const isSameItem = (left: Item, right: Item): boolean => {
  if (left.kind === 'block' || right.kind === 'block') {
    return left.kind === right.kind && left.kind === 'block' && right.kind === 'block' && left.b === right.b;
  }

  return left.id === right.id && left.items.length === right.items.length && left.items.every((item, i) => item === right.items[i]);
};

const isSameWorked = (left: Worked[], right: Worked[]): boolean =>
  left.length === right.length &&
  left.every((target, i) => target.key === right[i].key && target.image === right[i].image && target.imageBlockId === right[i].imageBlockId);

const isSameQuote = (left?: ReplyQuoteInfo, right?: ReplyQuoteInfo): boolean =>
  left === right || (!!left && !!right && left.blockId === right.blockId && left.text === right.text);

const isSameMarks = (left: RowMarks, right: RowMarks): boolean =>
  left.hidden === right.hidden && left.isContinued === right.isContinued && left.note === right.note && isSameQuote(left.replyQuote, right.replyQuote);

/**
 * Whether two rows draw the same. Rows are made again from the blocks on every change, but a block that did not change is the
 * same object (see `editBlock`), so only the row being written needs drawing again.
 */
export function isSameRow(left: PreparedRow, right: PreparedRow): boolean {
  return (
    left.key === right.key &&
    left.userIdx === right.userIdx &&
    left.sideChatIndex === right.sideChatIndex &&
    left.sideChatLabel === right.sideChatLabel &&
    left.isInLastTurn === right.isInLastTurn &&
    isSameItem(left.it, right.it) &&
    isSameMarks(left.marks, right.marks) &&
    isSameWorked(left.worked, right.worked)
  );
}
