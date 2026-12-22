import type { Block } from '../../../shared/transcript';
import { isHuddleEcho, isHuddleLine } from '../../../shared/huddle/lines';
import type { RowMarks } from '../chat-slots';
import { isGroupable, type Item } from '../groups';

/** A huddle so far (at its start marker) or in all (at its end marker). */
export interface HuddleStats {
  posts: number;
  experts: number;
  ms?: number;
}

/** What has to be remembered from row to row while a huddle is on. */
class RowMarker {
  private isOn = false;
  private isFacilitatorBefore = false;
  private lastFrom: string | null = null;
  private startTs: number | undefined;
  private posts = 0;
  private speakers = new Set<string>();

  /** `keepsLines`: the huddle's messages are shown rather than left out. */
  constructor(private keepsLines: boolean) {}

  mark(item: Item): RowMarks {
    const note = item.kind === 'block' ? this.count(item.b) : undefined;

    return { ...this.place(item), note };
  }

  /** Follows the markers and counts the posts; returns the totals at the end marker. */
  private count(block: Block): HuddleStats | undefined {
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
  private place(item: Item): RowMarks {
    const block = item.kind === 'block' ? item.b : undefined;
    const isWork = !block || isGroupable(block);
    if (this.isOn && isWork) {
      return { hidden: true };
    }

    if (block?.kind === 'user' && isHuddleLine(block.text)) {
      return { hidden: !this.keepsLines && isHuddleEcho(block.text) };
    }

    return this.group(block);
  }

  /** Which rows name their author: only the first of a run from the same one. */
  private group(block: Block | undefined): RowMarks {
    const isSpeaker = this.isOn && block?.kind === 'text';
    const isFacilitatorAgain = isSpeaker && this.isFacilitatorBefore;
    this.isFacilitatorBefore = isSpeaker;
    const from = block?.kind === 'huddle_post' ? String(block.from) : null;
    const isMemberAgain = from !== null && from === this.lastFrom;
    this.lastFrom = from;

    return { isContinued: isFacilitatorAgain || isMemberAgain };
  }
}

export function createRowMarker(keepsLines: boolean): (item: Item) => RowMarks {
  const marker = new RowMarker(keepsLines);

  return (item) => marker.mark(item);
}
