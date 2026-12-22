import { groupBlocks, isGroupable, type Item } from '@/groups';
import type { Block } from '../../../../shared/transcript';
import { isHuddleEcho, isHuddleLine } from '../../../../shared/huddle/lines';
import type { HuddleStats } from '../../huddle/components/huddle-messages';
import { copy } from '../../../../themes/active';

/** Turns a transcript's blocks into the rows that are drawn. */

export interface PreparedRow {
  key: number;
  it: Item;
  userIdx: number;
  sideChatIndex: number | undefined;
  sideChatLabel: string;
  /** During a huddle: this row is the facilitator's thinking, tools or words, and it comes right after someone else's row, so it says whose it is. */
  lead?: boolean;
  /** The facilitator's row follows another of its own rows: the name is not repeated. */
  cont?: boolean;
  /** A huddle message right after another from the same member: the avatar and name are not repeated. */
  continued?: boolean;
  /** Facilitator thinking and tool calls inside a huddle: not drawn here, shown in the moderator's trace. */
  hidden?: boolean;
  /** On a huddle marker: the huddle so far (start) or in all (end). */
  huddleStats?: HuddleStats;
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

/** What has to be remembered from row to row while a huddle is on. */
class Huddle {
  private isOn = false;
  private isFacilitatorBefore = false;
  private lastFrom: string | null = null;
  private startTs: number | undefined;
  private posts = 0;
  private speakers = new Set<string>();

  /** `keepsLines`: the huddle's messages are shown rather than left out. */
  constructor(private keepsLines: boolean) {}

  describe(it: Item): Partial<PreparedRow> {
    const huddleStats = it.kind === 'block' ? this.mark(it.b) : undefined;

    return { ...this.place(it), huddleStats };
  }

  /** Follows the markers and counts the posts; returns the totals at the end marker. */
  private mark(block: Block): HuddleStats | undefined {
    let stats: HuddleStats | undefined;
    if (block.kind === 'huddle_marker') {
      this.isOn = block.at === 'start';
      if (this.isOn) {
        this.startTs = block.ts;
        this.posts = 0;
        this.speakers.clear();
      } else {
        stats = { posts: this.posts, experts: this.speakers.size, ms: this.startTs && block.ts ? block.ts - this.startTs : undefined };
      }
    }

    if (this.isOn && block.kind === 'huddle_post') {
      this.posts++;
      this.speakers.add(String(block.from));
    } else if (this.isOn && block.kind === 'text') {
      this.posts++;
    }

    return stats;
  }

  /** Whose a row is. The facilitator's thinking and tool calls are its own business: the band leaves them out and the moderator's trace shows them. Its words are a message like any member's. */
  private place(it: Item): Partial<PreparedRow> {
    const block = it.kind === 'block' ? it.b : undefined;
    const isWork = !block || isGroupable(block);
    if (this.isOn && isWork) {
      return { hidden: true };
    }

    if (block?.kind === 'user' && isHuddleLine(block.text)) {
      return { hidden: !this.keepsLines && isHuddleEcho(block.text) }; // drawn as nothing
    }

    return this.group(block);
  }

  /** Which rows name their author: only the first of a run from the same one. */
  private group(block: Block | undefined): Partial<PreparedRow> {
    const isSpeaker = this.isOn && block?.kind === 'text';
    const lead = isSpeaker && !this.isFacilitatorBefore;
    const cont = isSpeaker && this.isFacilitatorBefore;
    this.isFacilitatorBefore = isSpeaker;
    const from = block?.kind === 'huddle_post' ? String(block.from) : null;
    const continued = from !== null && from === this.lastFrom;
    this.lastFrom = from;

    return { lead, cont, continued };
  }
}

export function prepareRows(blocks: Block[], keepsHuddleLines: boolean) {
  const users = blocks.filter((block) => block.kind === 'user').length;
  const huddle = new Huddle(keepsHuddleLines);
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

    rows.push({ key: it.kind === 'block' ? it.b.id : it.id, it, userIdx, sideChatIndex, sideChatLabel, ...huddle.describe(it) });
  }

  return { rows, turnEnds: findTurnEnds(blocks), lastPlanId: [...blocks].reverse().find((block) => block.kind === 'plan')?.id };
}
