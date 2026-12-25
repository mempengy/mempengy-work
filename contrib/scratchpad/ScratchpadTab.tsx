import { useEffect, useState } from 'preact/hooks';
import type { BodyProps } from '../../src/feature-api/renderer';
import { onContribEvent } from '../../src/feature-api/renderer';
import type { ContribTab } from '../../src/feature-api/renderer';
import { copy } from './copy';
import { scratchpadContract } from './shared';
import { api } from './state';

export default function ScratchpadTab({ threadId }: BodyProps<ContribTab>) {
  const [note, setNote] = useState<{ threadId: string; text: string }>();

  useEffect(() => {
    if (!threadId) {
      return;
    }

    void api.read(threadId).then((text) => setNote({ threadId, text: text ?? '' }));

    return onContribEvent(scratchpadContract, 'changed', (e) => e.threadId === threadId && setNote(e));
  }, [threadId]);

  if (!threadId) {
    return <div class="p-4 text-xs text-muted-foreground">{copy.noChat}</div>;
  }

  return (
    <textarea
      aria-label={copy.title}
      placeholder={copy.placeholder}
      // Until this chat's note has loaded, typing would overwrite it.
      disabled={note?.threadId !== threadId}
      value={note?.threadId === threadId ? note.text : ''}
      class="h-full w-full resize-none bg-transparent p-4 text-[13px] leading-relaxed outline-none"
      onInput={(e) => {
        const text = e.currentTarget.value;
        setNote({ threadId, text });
        void api.write(threadId, text);
      }}
    />
  );
}
