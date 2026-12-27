import { Copy } from 'lucide-preact';
import { Button } from '@mempengy/ui/components/ui/button';
import { copy } from '@mempengy/shared/features/scratchpad/copy';
import { api } from './state';

export function ScratchpadActions({ threadId }: { threadId: string | null }) {
  const copyNote = async () => {
    if (threadId) {
      await navigator.clipboard.writeText((await api.read(threadId)) ?? '');
    }
  };

  return (
    <Button variant="ghost" size="icon" title={copy.copyText} aria-label={copy.copyText} onClick={() => void copyNote()}>
      <Copy size={14} />
    </Button>
  );
}
