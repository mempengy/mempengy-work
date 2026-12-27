import type { RefObject } from 'preact';
import type { BlockNoteEditor } from '@blocknote/core';
import { fadeWords } from '../doc-editor/fade';
import type { Changed } from '../doc-editor/markdown';

type Options = {
  body: RefObject<HTMLDivElement | null>;
  /** The user scrolled by hand, so stop following the agent. */
  manual: { current: boolean };
  /** Text that streamed in has already faded; only blocks that arrive whole (and tables, code) get the block fade. */
  streamed: boolean;
};

/** Fades in what the agent has just written and scrolls to it. */
export function revealChanges(editor: Pick<BlockNoteEditor, 'prosemirrorView'>, changed: Changed[], { body, manual, streamed }: Options) {
  fadeWords(editor, changed);
  const whole = changed.filter((change) => !change.plain || !streamed);
  const els = whole.map((change) => body.current?.querySelector<HTMLElement>(`[data-id="${change.id}"]`)).filter(Boolean) as HTMLElement[];
  if (!streamed) {
    for (const el of els.filter((_, i) => !whole[i].plain)) {
      el.classList.add('fresh-block');
      setTimeout(() => el.classList.remove('fresh-block'), 1400);
    }
  }

  // Follow the writing unless the user has scrolled or typed on their own.
  if (!manual.current && !streamed) {
    els[0]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}
