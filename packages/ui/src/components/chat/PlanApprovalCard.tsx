import { ClipboardCheck } from 'lucide-react';
import { useState } from 'react';
import { answerThreadQuestions } from '@/agent';
import type { Block } from '@mempengy/shared/transcript';
import { copy } from '@mempengy/themes/active';
import { Button } from '../ui/button';
import { usePaneId, usePaneThreadId } from '@/pane-context';

/** What is typed for each request, so it survives the row being scrolled out of a long conversation and back. */
const drafts = new Map<string, string>();

/** Asks to approve the plan written above it: approve, keep planning, or say what to change. */
export function PlanApprovalCard({ b, threadId }: { b: Extract<Block, { kind: 'ask' }>; threadId?: string }) {
  const paneThreadId = usePaneThreadId();
  // Kept per split pane: the same plan in two panes has a note of its own in each.
  const draftKey = `${usePaneId() ?? ''} ${b.callId}`;
  const [text, setText] = useState(() => drafts.get(draftKey) ?? '');
  const question = b.questions[0];
  const [approve, keepPlanning] = question.options;
  const words = text.trim();

  const type = (value: string) => {
    drafts.set(draftKey, value);
    setText(value);
  };

  const answer = (label: string | undefined) => {
    for (const key of drafts.keys()) {
      if (key.endsWith(` ${b.callId}`)) {
        drafts.delete(key); // answered: no pane has a note for it any more
      }
    }

    const answers = [{ question: question.question, selected: label ? [label] : [], text: words || undefined }];
    void answerThreadQuestions(threadId ?? paneThreadId, b.callId, answers);
  };

  return (
    <div className="enter rounded-xl border bg-card p-3.5 shadow-card" role="group" aria-label={copy.chat.planApproval.title}>
      <div className="flex items-center gap-2 font-medium">
        <ClipboardCheck size={14} className="shrink-0 text-primary" />
        {copy.chat.planApproval.title}
      </div>
      <p className="mt-1.5 select-text text-[13px] text-muted-foreground">{question.question}</p>
      <input
        value={text}
        onChange={(e) => type((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && words) {
            answer(undefined);
          }
        }}
        aria-label={copy.chat.planApproval.change}
        placeholder={copy.chat.planApproval.change}
        className="mt-3 block w-full rounded-lg border bg-muted/35 px-3 py-2 text-[13px] outline-none placeholder:text-muted-foreground/70 focus:border-primary/40 focus:bg-card"
      />
      <div className="mt-3 flex justify-end gap-1.5">
        {words ? (
          <Button size="sm" onClick={() => answer(undefined)}>
            {copy.chat.planApproval.send}
          </Button>
        ) : (
          <>
            <Button size="sm" variant="outline" onClick={() => answer(keepPlanning.label)}>
              {keepPlanning.label}
            </Button>
            <Button size="sm" onClick={() => answer(approve.label)}>
              {approve.label}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
