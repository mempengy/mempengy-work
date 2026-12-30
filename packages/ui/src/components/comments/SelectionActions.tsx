import { MessageSquarePlus, Quote } from 'lucide-react';
import { createSideChat, statusOf } from '@/agent';
import { docsOf } from '@/docs';
import { addQuote } from '@/quotes';
import { copy } from '@mempengy/themes/active';
import { useComposerKey } from '@/pane-context';

type Props = {
  id: string | null;
  doc: number | null;
  quote: string;
  onComment: () => void;
  onDone: () => void;
};

/** Comment, Quote and Side chat, under the formatting buttons. */
export function SelectionActions({ id, doc, quote, onComment, onDone }: Props) {
  const composerKey = useComposerKey();
  const parentBusy = !!id && ['running', 'approval'].includes(statusOf(id));
  const dropSelection = () => {
    window.getSelection()?.removeAllRanges();
    onDone();
  };

  const addToChat = () => {
    addQuote(composerKey, quote, docsOf(id).find((candidate) => candidate.id === doc)?.title);
    dropSelection();
  };

  const openSideChat = () => {
    const title = docsOf(id).find((candidate) => candidate.id === doc)?.title ?? copy.editor.comments.document;
    if (id) {
      void createSideChat(id, { type: 'doc', label: title, quote });
    }

    dropSelection();
  };

  return (
    <div className={'flex items-center justify-center whitespace-nowrap'}>
      <button
        className="flex items-center gap-1.5 h-7 rounded-md px-2 transition-colors hover:bg-accent"
        onMouseDown={(e) => e.preventDefault()}
        onClick={onComment}
      >
        <MessageSquarePlus size={13} />
        {copy.editor.comments.commentInline}
      </button>
      <span className="mx-1 h-4 w-px bg-border" />
      <button
        className="flex items-center gap-1.5 h-7 rounded-md px-2 transition-colors hover:bg-accent"
        onMouseDown={(e) => e.preventDefault()}
        onClick={addToChat}
      >
        <Quote size={13} />
        {copy.editor.comments.quote}
      </button>
      <span className="mx-1 h-4 w-px bg-border" />
      <button
        disabled={parentBusy}
        title={parentBusy ? copy.editor.comments.waitFirst : copy.editor.comments.sideTitle}
        className="flex items-center gap-1.5 h-7 rounded-md px-2 transition-colors hover:bg-accent disabled:opacity-40"
        onMouseDown={(e) => e.preventDefault()}
        onClick={openSideChat}
      >
        <MessageSquarePlus size={13} />
        {copy.editor.comments.sideChat}
      </button>
    </div>
  );
}
