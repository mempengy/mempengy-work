import { Link2, Loader2 } from 'lucide-preact';
import { useState } from 'preact/hooks';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { parseReviewUrl } from '../common/remote-url';
import { copy } from '../copy';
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
    <div class="space-y-1.5">
      <div class="flex items-center gap-2 rounded-xl border bg-card p-1.5 pl-3 shadow-card transition-shadow focus-within:border-foreground/30">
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
          <Badge variant="primary" shape="pill">
            {copy.home.detected[detected.source]}
          </Badge>
        )}
        <Button size="sm" disabled={!trimmed || openingReviewKey.value !== null} onClick={open}>
          {isOpening ? <Loader2 size={13} class="animate-spin" /> : copy.open}
          {!isOpening && trimmed && <Kbd class="border-primary-foreground/30 bg-primary-foreground/15 text-primary-foreground">↵</Kbd>}
        </Button>
      </div>
      <p class="px-1 text-xs text-muted-foreground">{copy.home.openerHint}</p>
    </div>
  );
}
