import { toMarkdown } from '../doc-editor/markdown';

/** What the editor and the store last agreed on, for the document on screen. */
export interface Synced {
  /** The editor's markdown then. Empty before the first load. The user's changes are what differs from it. */
  text: string;
  /** The store's markdown then, which keeps its own spelling. */
  stored: string;
  version: number;
  /** Saves run one after another, each building on the one before. */
  saving: Promise<void>;
}

export const createSynced = (): Synced => ({ text: '', stored: '', version: 0, saving: Promise.resolve() });

/** The user has typed something the store does not have. */
export const hasUnsavedTyping = async (editor: Parameters<typeof toMarkdown>[0], synced: Synced) =>
  synced.text !== '' && (await toMarkdown(editor)) !== synced.text;
