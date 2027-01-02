import { Link2, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { gitProviderView } from '@mempengy/feature-api/renderer';
import { Badge } from '@mempengy/ui/components/ui/badge';
import { Button } from '@mempengy/ui/components/ui/button';
import { Kbd } from '@mempengy/ui/components/ui/kbd';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { keyOfTarget, openReview } from './openReview';
import { openingReviewKey, reviewConfig } from './state';

function recognizedServerLabel(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const matched = reviewConfig.value?.servers.find((entry) => entry.server.host === host);
  if (!matched) {
    return null;
  }

  const view = gitProviderView(matched.server.providerId);
  const noun = view?.changeRequest?.one;

  return noun ? `${matched.server.label} ${noun}` : matched.server.label;
}

/** The one field that opens a review from a link. It names what it recognized before Enter opens it. */
export function ReviewOpener() {
  const [url, setUrl] = useState('');
  const trimmed = url.trim();
  const detectedLabel = recognizedServerLabel(trimmed);
  const isOpening = openingReviewKey.value === keyOfTarget({ kind: 'url', url: trimmed });

  const open = () => {
    if (trimmed) {
      void openReview({ kind: 'url', url: trimmed });
    }
  };

  return (
    <div className="flex items-center gap-2 rounded-xl border bg-card p-1.5 pl-3 shadow-card transition-[border-color,box-shadow] duration-200 ease-[var(--ease)] focus-within:border-foreground/25 focus-within:shadow-composer-focus">
      <Link2 size={15} className="shrink-0 text-muted-foreground" />
      <input
        type="text"
        value={url}
        onChange={(e) => setUrl((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => e.key === 'Enter' && open()}
        placeholder={copy.home.openerPlaceholder}
        className="min-w-0 flex-1 bg-transparent py-1 text-[13px] focus:outline-none"
      />
      {detectedLabel && (
        <Badge key={detectedLabel} variant="primary" shape="pill" className="cr-chip-in">
          {detectedLabel}
        </Badge>
      )}
      <Button size="sm" disabled={!trimmed || openingReviewKey.value !== null} onClick={open}>
        {isOpening ? <Loader2 size={13} className="animate-spin" /> : copy.open}
        {!isOpening && trimmed && <Kbd className="cr-chip-in border-primary-foreground/30 bg-primary-foreground/15 text-primary-foreground">↵</Kbd>}
      </Button>
    </div>
  );
}
