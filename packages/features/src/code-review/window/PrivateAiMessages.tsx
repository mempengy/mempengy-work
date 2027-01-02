import { Lock } from 'lucide-react';
import { personaName, Waiting } from '@mempengy/feature-api/renderer';
import { Avatar } from '@mempengy/ui/components/ui/avatar';
import { Button } from '@mempengy/ui/components/ui/button';
import type { PrivateNote } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { CollapsibleMarkdown } from './CollapsibleMarkdown';
import { ConfirmPopover } from './ConfirmPopover';
import { PengyMarkAvatar } from './PengyMarkAvatar';
import { streamingNoteDeltas } from './state';

/** Pengy's private replies in a thread, set apart by a tint and a lock rather than a box inside a box. */
export function PrivateAiMessages({
  notes,
  remoteName,
  onUseAsReply,
  onDismiss
}: {
  notes: PrivateNote[];
  remoteName: string;
  onUseAsReply: (note: PrivateNote, text: string) => void;
  onDismiss: (note: PrivateNote) => void;
}) {
  const liveText = streamingNoteDeltas.value;

  return (
    <div className="mx-3 mb-3 space-y-3 rounded-lg bg-secondary/70 p-3">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Lock size={11} />
        {copy.thread.privateNotOn(remoteName)}
      </div>
      {notes.map((note) => {
        const text = liveText[note.id] ?? note.body;
        const isAssistant = note.role === 'assistant';

        return (
          <div key={note.id} className="flex items-start gap-2.5">
            {isAssistant ? <PengyMarkAvatar size="sm" /> : <Avatar size="sm" name={copy.thread.you} tone="neutral" />}
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-semibold">{isAssistant ? personaName() : copy.thread.you}</div>
              <div className="mt-0.5">
                {text ? (
                  <CollapsibleMarkdown text={text} isStreaming={isAssistant && liveText[note.id] !== undefined} collapsedHeight={160} />
                ) : (
                  <span className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Waiting size={15} />
                    {copy.thread.thinking}
                  </span>
                )}
              </div>
              <div className="mt-1.5 flex items-center gap-1.5">
                {isAssistant && text && (
                  <Button variant="outline" size="sm" onClick={() => onUseAsReply(note, text)}>
                    {copy.thread.useAsReply(remoteName)}
                  </Button>
                )}
                <ConfirmPopover title={copy.thread.dismissNoteConfirm} confirmLabel={copy.thread.dismiss} align="start" onConfirm={() => onDismiss(note)}>
                  <Button variant="ghost" size="sm">
                    {copy.thread.dismiss}
                  </Button>
                </ConfirmPopover>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
