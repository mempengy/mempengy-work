import { Link2, Loader2 } from 'lucide-preact';
import { useState } from 'preact/hooks';
import { Badge } from '@mempengy/ui/components/ui/badge';
import { Button } from '@mempengy/ui/components/ui/button';
import { Kbd } from '@mempengy/ui/components/ui/kbd';
import { parseReviewUrl } from '@mempengy/shared/features/code-review/common/remote-url';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { keyOfTarget, openReview } from './openReview';
import { openingReviewKey } from './state';

/** The one field that opens a review from a link. It names what it recognized before Enter opens it. */
export function ReviewOpener() {
  const [url, setUrl] = useState('');
  const trimmed = url.trim();
  const detected = parseReviewUrl(trimmed);
  const isOpening = openingReviewKey.value === keyOfTarget({ kind: 'url', url: trimmed });

  const open = () => {
    if (trimmed) {
      void openReview({ kind: 'url', url: trimmed });
    }
  };

  return (
    <div class="flex items-center gap-2 rounded-xl border bg-card p-1.5 pl-3 shadow-card transition-[border-color,box-shadow] duration-200 ease-[var(--ease)] focus-within:border-foreground/25 focus-within:shadow-composer-focus">
      <Link2 size={15} class="shrink-0 text-muted-foreground" />
      <input
        type="text"
        value={url}
        onInput={(e) => setUrl((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => e.key === 'Enter' && open()}
        placeholder={copy.home.openerPlaceholder}
        class="min-w-0 flex-1 bg-transparent py-1 text-[13px] focus:outline-none"
      />
      {detected && (
        <Badge key={detected.source} variant="primary" shape="pill" class="cr-chip-in">
          {copy.home.detected[detected.source]}
        </Badge>
      )}
      <Button size="sm" disabled={!trimmed || openingReviewKey.value !== null} onClick={open}>
        {isOpening ? <Loader2 size={13} class="animate-spin" /> : copy.open}
        {!isOpening && trimmed && <Kbd class="cr-chip-in border-primary-foreground/30 bg-primary-foreground/15 text-primary-foreground">↵</Kbd>}
      </Button>
    </div>
  );
}
