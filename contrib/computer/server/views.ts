/**
 * What each chat was shown of each window. Elements keep their id from one read to the next, though the driver renames them every
 * time, so after an action the model can be sent only what changed.
 */
import { KEEP_SCREENSHOTS } from '../../../src/main/agent/screenshots';
import type { Item, Node } from './results';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What was last read of a chat's window. */
export interface Shown {
  /** The elements that may be acted on. */
  items: Item[];
  /** Everything in the window, in order, also what cannot be acted on. */
  nodes: Node[];
  /** Where each element is, from the window's top-left corner, so it holds when the window moves. By the driver's token. */
  boxes: Map<string, Box>;
  /** Screenshot pixels for each screen point. */
  scale: number;
  /** The driver's outline, which unlike the lines shown has no ids, so two reads can be compared. */
  outline: string;
  /** The lines of the outline, by position, whose numbers change by themselves, such as a timer or a progress bar. */
  restless: Set<number>;
  /** How many dialog sheets the window showed. */
  sheets: number;
  /** The driver ran out of time or the window has too many lines, so what is not listed may still be there. */
  isPartial: boolean;
}

/** What the model has been sent of a window, all changes included. */
interface Sent {
  lines: string[];
  /** Which of the chat's views was the last to show the whole window. */
  wholeAt: number;
  turn: number;
}

/** What an element is, without the value it holds, which changes as a field is filled in or a box is ticked. */
const identity = ({ role, words }: Pick<Item, 'role' | 'words'>) => `${role}\0${words.replace(/\s*= ".*$/s, '')}`;

const grouped = (items: Item[]): Map<string, Item[]> => {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    groups.set(identity(item), [...(groups.get(identity(item)) ?? []), item]);
  }

  return groups;
};

/**
 * Gives each element the id it had in the read before, or a new one. Elements that look the same are told apart by their order,
 * which says nothing once there are more or fewer of them, so then all of them get new ids.
 */
export function assignIds(items: Item[], previous: Item[], newId: () => string): void {
  const before = grouped(previous);
  for (const [key, alike] of grouped(items)) {
    const old = before.get(key);
    alike.forEach((item, i) => {
      item.id = old?.length === alike.length ? old[i].id : newId();
    });
  }
}

const idOf = (line: string) => /^\s*\[(e\d+)\]/.exec(line)?.[1];

/** For each pair of positions, how many lines the rest of both have in common, in order. */
function commonLengths(old: string[], now: string[]): number[][] {
  const lengths = Array.from({ length: old.length + 1 }, () => Array.from({ length: now.length + 1 }, () => 0));
  for (let i = old.length - 1; i >= 0; i--) {
    for (let j = now.length - 1; j >= 0; j--) {
      lengths[i][j] = old[i] === now[j] ? lengths[i + 1][j + 1] + 1 : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }

  return lengths;
}

/** The lines that differ, each run of them after the line it follows: `~` changed, `+` new, `-` gone. */
export function changedLines(old: string[], now: string[]): string[] {
  const lengths = commonLengths(old, now);
  const out: string[] = [];
  let gone: string[] = [];
  let added: string[] = [];
  let context: string | undefined;
  const flush = () => {
    if (!gone.length && !added.length) {
      return;
    }

    const ids = (lines: string[]) => new Set(lines.map(idOf).filter(Boolean));
    const [goneIds, addedIds] = [ids(gone), ids(added)];
    out.push(
      ...(context === undefined ? [] : [`  ${context}`]),
      ...gone.filter((line) => !addedIds.has(idOf(line))).map((line) => `- ${line}`),
      ...added.map((line) => `${goneIds.has(idOf(line)) ? '~' : '+'} ${line}`)
    );
    [gone, added] = [[], []];
  };

  let i = 0;
  let j = 0;
  while (i < old.length || j < now.length) {
    if (i < old.length && j < now.length && old[i] === now[j]) {
      flush();
      context = now[j];
      i++;
      j++;
    } else if (j >= now.length || (i < old.length && lengths[i + 1][j] >= lengths[i][j + 1])) {
      gone.push(old[i++]);
    } else {
      added.push(now[j++]);
    }
  }

  flush();

  return out;
}

const chatOf = (key: string) => key.split('\0')[0];

/** The last read of each window, keyed by chat and window, and what the model was sent of it. */
export class Views extends Map<string, Shown> {
  private lastId = 0;
  /** How many views each chat was sent, of any window. */
  private count = new Map<string, number>();
  private sent = new Map<string, Sent>();

  /** `turn` changes with every turn of a chat: the user may have gone back in the chat in between, past what was sent. */
  constructor(private turn: () => number = () => 0) {
    super();
  }

  newId = (): string => `e${++this.lastId}`;

  /** Counts a view that does not show the whole window, such as a part of it or a list of windows. */
  countOther(key: string): number {
    const count = (this.count.get(chatOf(key)) ?? 0) + 1;
    this.count.set(chatOf(key), count);

    return count;
  }

  /** Records that the model is sent all of the window. */
  sendWhole(key: string, text: string): void {
    this.sent.set(key, { lines: text.split('\n'), wholeAt: this.countOther(key), turn: this.turn() });
  }

  /**
   * What changed since the model was last sent this window, and records that it is sent. Nothing when all of it should be sent:
   * the view the changes build on is no longer sure to be in the chat, since only the newest few are kept, or most of it changed.
   */
  sendChanges(key: string, text: string): string[] | undefined {
    const sent = this.sent.get(key);
    const next = (this.count.get(chatOf(key)) ?? 0) + 1;
    if (!sent || sent.turn !== this.turn() || next - sent.wholeAt >= KEEP_SCREENSHOTS) {
      return undefined;
    }

    const lines = text.split('\n');
    const changes = changedLines(sent.lines, lines);
    if (changes.length * 2 > lines.length) {
      return undefined;
    }

    this.sent.set(key, { ...sent, lines });
    this.countOther(key);

    return changes;
  }
}
