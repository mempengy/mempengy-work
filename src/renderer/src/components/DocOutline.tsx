import { cn } from '@/lib/utils';
import { copy } from '../../../themes/active';
import { normalizeClaimHeading } from '../actors/ClaimGlow';
import { memberLook } from '../actors/looks';
import type { Claim } from '../chat-slots';

export interface Heading {
  id: string;
  level: number;
  text: string;
}

function findHeadingClaim(heading: Heading, claims: readonly Claim[] | undefined): Claim | undefined {
  if (!claims?.length) {
    return undefined;
  }

  const normalizedTitle = normalizeClaimHeading(heading.text);

  return claims.find((claim) => {
    if (claim.blockId && claim.blockId === heading.id) {
      return true;
    }

    if (claim.part.startsWith('heading:')) {
      return normalizeClaimHeading(claim.part.slice('heading:'.length)) === normalizedTitle;
    }

    return false;
  });
}

/** The document's headings. The one being read is marked, and headings held by an agent carry a live status dot. */
export function DocOutline({
  headings,
  current,
  onPick,
  claims
}: {
  headings: Heading[];
  current: string | null;
  onPick: (id: string) => void;
  claims?: readonly Claim[];
}) {
  const top = Math.min(...headings.map((heading) => heading.level));

  return (
    <nav aria-label={copy.editor.doc.contents}>
      {headings.map((heading) => {
        const activeClaim = findHeadingClaim(heading, claims);
        const activeLook = activeClaim ? memberLook(activeClaim.actor) : undefined;

        return (
          <button
            key={heading.id}
            title={activeLook ? `${heading.text} — ${copy.huddle.claim.editingBy(activeLook.name)}` : heading.text}
            aria-current={heading.id === current || undefined}
            class={cn(
              'flex w-full items-center justify-between gap-2 rounded-md py-1 pr-2 text-left text-[13px] transition-colors hover:bg-accent',
              heading.id === current ? 'bg-accent text-foreground' : 'text-muted-foreground'
            )}
            style={{ paddingLeft: 8 + (heading.level - top) * 12 }}
            onClick={() => onPick(heading.id)}
          >
            <span class="min-w-0 truncate">{heading.text}</span>
            {activeLook && (
              <span
                class="size-2 shrink-0 rounded-full animate-pulse"
                style={{ background: activeLook.color }}
                aria-label={copy.huddle.claim.editingBy(activeLook.name)}
              />
            )}
          </button>
        );
      })}
    </nav>
  );
}
