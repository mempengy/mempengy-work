import type { Actor } from '../../../src/shared/actor';
import type { Block } from '../../../src/shared/transcript';
import { HUDDLE_FEATURE, type HuddleQuote } from './events';

/** What the huddle keeps in a chat's transcript, as a block of the feature kind carries it. */
export type HuddleBlock =
  | { id: number; kind: 'huddle_post'; from: Actor; name: string; text: string; mentions: string[]; messageId?: number; quote?: HuddleQuote; answers?: number }
  | { id: number; kind: 'huddle_roster'; change: 'joined' | 'left'; name: string }
  | { id: number; kind: 'huddle_stopped'; names: string[] }
  | { id: number; kind: 'huddle_marker'; at: 'start' | 'end'; huddleId: string; goal?: string; title?: string; ts?: number };

const seen = new WeakMap<Block, HuddleBlock | null>();

/** The huddle's block inside a block of the transcript, or undefined for any other. The same one comes back for the same block. */
export function huddleBlockOf(block: Block): HuddleBlock | undefined {
  if (block.kind !== 'feature' || block.feature !== HUDDLE_FEATURE) {
    return undefined;
  }

  let typed = seen.get(block);
  if (typed === undefined) {
    typed = { id: block.id, kind: `huddle_${block.name}`, ...block.body } as HuddleBlock;
    seen.set(block, typed);
  }

  return typed ?? undefined;
}

/** A block of the huddle's kind, narrowed. */
export const isHuddleBlock = <Kind extends HuddleBlock['kind']>(block: HuddleBlock | undefined, kind: Kind): block is Extract<HuddleBlock, { kind: Kind }> =>
  block?.kind === kind;

/** A huddle block as the transcript keeps it. */
export function toFeatureBlock({ id, kind, ...body }: HuddleBlock): Extract<Block, { kind: 'feature' }> {
  return { id, kind: 'feature', feature: HUDDLE_FEATURE, name: kind.slice('huddle_'.length), body };
}
