import type { TextBlock } from '../../../../shared/block-write';

/** What the editor and the store last agreed on, for the document on screen. */
export interface Synced {
  /** The editor's markdown then. Empty before the first load. The user's changes are what differs from it. */
  text: string;
  /** The store's markdown then, which keeps its own spelling. */
  stored: string;
  version: number;
  /** The store's blocks then, under the IDs the editor's blocks carry. Null when they could not be paired, and the whole text is saved. */
  blocks: TextBlock[] | null;
  /** The ID of the block holding the title line. */
  titleId: string | null;
  /** Saves run one after another, each building on the one before. */
  saving: Promise<void>;
}

export const createSynced = (): Synced => ({ text: '', stored: '', version: 0, blocks: null, titleId: null, saving: Promise.resolve() });

/** The user has typed something the store does not have. */
export const hasUnsavedTyping = async (read: () => Promise<string>, synced: Synced) => synced.text !== '' && (await read()) !== synced.text;
