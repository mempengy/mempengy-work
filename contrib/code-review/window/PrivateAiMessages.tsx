import { Lock, Sparkles } from 'lucide-preact';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import type { PrivateNote } from '../common/types';
import { copy } from '../copy';

/** Claude's private replies in a thread, set apart by a tint and a lock rather than a box inside a box. */
export function PrivateAiMessages({
  notes,
  remoteName,
  liveText,
  onUseAsReply,
  onDismiss
}: {
  notes: PrivateNote[];
  remoteName: string;
  liveText: Record<string, string>;
  onUseAsReply: (note: PrivateNote, text: string) => void;
  onDismiss: (note: PrivateNote) => void;
}) {
  return (
    <div class="mx-3 mb-3 space-y-3 rounded-lg bg-secondary/70 p-3">
      <div class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Lock size={11} />
        {copy.thread.privateNotOn(remoteName)}
      </div>
      {notes.map((note) => {
        const text = liveText[note.id] ?? note.body;
        const isAssistant = note.role === 'assistant';

        return (
          <div key={note.id} class="flex items-start gap-2.5">
            <Avatar size="sm" name={copy.thread.you} tone={isAssistant ? 'brand' : 'neutral'}>
              {isAssistant ? <Sparkles size={11} /> : undefined}
            </Avatar>
            <div class="min-w-0 flex-1">
              <div class="text-xs font-semibold">{isAssistant ? copy.thread.claude : copy.thread.you}</div>
              <div class="mt-0.5 whitespace-pre-wrap text-xs leading-relaxed">{text || copy.thread.thinking}</div>
              <div class="mt-1.5 flex items-center gap-1.5">
                {isAssistant && text && (
                  <Button variant="outline" size="sm" onClick={() => onUseAsReply(note, text)}>
                    {copy.thread.useAsReply(remoteName)}
                  </Button>
                )}
                <Button variant="ghost" size="sm" onClick={() => onDismiss(note)}>
                  {copy.thread.dismiss}
                </Button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
