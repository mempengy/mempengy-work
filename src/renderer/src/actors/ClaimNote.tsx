import { useState } from 'preact/hooks';
import { ChevronDown, Search } from 'lucide-preact';
import { cn } from '@/lib/utils';
import { usePaneThreadId } from '@/pane-context';
import type { Actor } from '../../../shared/actor';
import { copy } from '../../../themes/active';
import type { Claim, Look } from '../chat-slots';
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover';
import { ActorMark } from './ActorMark';
import { ProfilePopover, profileForActor } from './ProfilePopover';
import { claimsOn, memberLook, releaseClaim } from './looks';

/** What a claim's part reads as to the user: a heading's text, "slide 3", a range, a node, or the whole page. */
export const partLabel = (part: string): string => {
  if (part === 'page') {
    return copy.huddle.claim.page;
  }

  if (part.startsWith('heading:')) {
    return part.slice('heading:'.length);
  }

  if (part.startsWith('block:')) {
    return `“${part.slice('block:'.length)}…”`;
  }

  if (part.startsWith('slide:')) {
    return copy.huddle.claim.slide(part.slice('slide:'.length));
  }

  if (part.startsWith('range:')) {
    return part.slice('range:'.length);
  }

  if (part.startsWith('node:')) {
    return copy.huddle.claim.node(part.slice('node:'.length));
  }

  return part;
};

/** Formats a count using the most natural unit for the active claims (sections, slides, ranges, or parts). */
function formatClaimUnitCount(claims: readonly Claim[]): string {
  const count = claims.length;
  if (claims.every((claim) => claim.part.startsWith('slide:'))) {
    return copy.huddle.claim.slidesCount(count);
  }

  if (claims.every((claim) => claim.part.startsWith('range:'))) {
    return copy.huddle.claim.rangesCount(count);
  }

  if (claims.every((claim) => claim.part.startsWith('heading:') || claim.part.startsWith('block:') || claim.part === 'page')) {
    return copy.huddle.claim.sectionsCount(count);
  }

  return copy.huddle.claim.partsCount(count);
}

interface ClaimGroup {
  actor: Actor;
  look: Look;
  claims: Claim[];
}

function groupClaimsByActor(claims: readonly Claim[]): ClaimGroup[] {
  const groups = new Map<Actor, Claim[]>();
  for (const claim of claims) {
    const existing = groups.get(claim.actor);
    if (existing) {
      existing.push(claim);
    } else {
      groups.set(claim.actor, [claim]);
    }
  }

  return [...groups.entries()].map(([actor, actorClaims]) => ({ actor, look: memberLook(actor), claims: actorClaims }));
}

function releaseClaims(claims: readonly Claim[]): void {
  for (const claim of claims) {
    releaseClaim({ ...claim, blockId: undefined });
  }
}

function ClaimTrigger({ groups, claims, isOpen }: { groups: readonly ClaimGroup[]; claims: readonly Claim[]; isOpen: boolean }) {
  const isSingleAgent = groups.length === 1;
  const singleGroup = groups[0];
  const unitCount = formatClaimUnitCount(claims);
  const ariaLabel = isSingleAgent
    ? copy.huddle.claim.editing(singleGroup.look.name, claims.length === 1 ? partLabel(claims[0].part) : unitCount)
    : `${copy.huddle.claim.agentsCount(groups.length)} · ${unitCount}`;

  return (
    <PopoverTrigger asChild>
      <button
        type="button"
        class={cn(
          'pop inline-flex h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-full border border-border bg-muted/60 px-2 text-xs text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
          isOpen && 'bg-accent'
        )}
        aria-label={ariaLabel}
      >
        {isSingleAgent ? (
          <>
            <span class="relative flex shrink-0 items-center">
              <ActorMark actor={singleGroup.actor} size={16} />
              <span class="absolute -bottom-0.5 -right-0.5 size-2 animate-pulse rounded-full ring-2 ring-card" style={{ background: singleGroup.look.color }} />
            </span>
            <span class="hidden max-w-[140px] truncate font-medium sm:inline">{singleGroup.look.name}</span>
            <span class="truncate text-muted-foreground">
              {claims.length === 1 ? (
                <>
                  {copy.huddle.claim.editingCount('')}
                  <span class="font-medium text-foreground">{partLabel(claims[0].part)}</span>
                </>
              ) : (
                copy.huddle.claim.editingCount(unitCount)
              )}
            </span>
          </>
        ) : (
          <>
            <span class="flex shrink-0 items-center">
              {groups.slice(0, 3).map((group, index) => (
                <span key={group.actor} class={cn('rounded-full ring-2 ring-card', index > 0 && '-ml-1.5')}>
                  <ActorMark actor={group.actor} size={16} />
                </span>
              ))}
            </span>
            <span class="truncate font-medium">{copy.huddle.claim.agentsCount(groups.length)}</span>
            <span class="truncate text-muted-foreground">· {unitCount}</span>
          </>
        )}
        <ChevronDown size={12} class="shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>
    </PopoverTrigger>
  );
}

function ClaimGroupRow({ group, isMultiAgent, onJump }: { group: ClaimGroup; isMultiAgent: boolean; onJump?: (claim: Claim) => void }) {
  return (
    <div class="py-1.5">
      <div class="flex items-center justify-between gap-2 px-3 py-1">
        <ProfilePopover profile={profileForActor(group.actor, usePaneThreadId())} class="flex min-w-0 items-center gap-1.5">
          <ActorMark actor={group.actor} size={16} />
          <span class="truncate text-xs font-semibold text-foreground">{group.look.name}</span>
          <span class="shrink-0 text-xs tabular-nums text-muted-foreground">({group.claims.length})</span>
        </ProfilePopover>
        {isMultiAgent && group.claims.length > 1 && (
          <button
            type="button"
            class="shrink-0 cursor-pointer text-xs font-medium text-muted-foreground hover:text-destructive"
            aria-label={copy.huddle.claim.releaseAllFrom(group.look.name)}
            onClick={() => releaseClaims(group.claims)}
          >
            {copy.huddle.claim.releaseAll}
          </button>
        )}
      </div>

      <div class="mt-0.5 space-y-0.5 px-1.5">
        {group.claims.map((claim) => {
          const label = partLabel(claim.part);

          return (
            <div
              key={`${claim.part}:${claim.actor}`}
              class="group flex items-center justify-between gap-2 rounded-md px-2 py-1 transition-colors hover:bg-accent"
            >
              {onJump ? (
                <button type="button" title={label} class="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left" onClick={() => onJump(claim)}>
                  <span class="size-1.5 shrink-0 rounded-full" style={{ background: group.look.color }} />
                  <span class="truncate text-xs text-foreground">{label}</span>
                </button>
              ) : (
                <div title={label} class="flex min-w-0 flex-1 items-center gap-2">
                  <span class="size-1.5 shrink-0 rounded-full" style={{ background: group.look.color }} />
                  <span class="truncate text-xs text-foreground">{label}</span>
                </div>
              )}
              <button
                type="button"
                class="shrink-0 cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground opacity-75 transition-opacity hover:bg-card hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100"
                title={copy.huddle.claim.release}
                aria-label={copy.huddle.claim.releaseFrom(group.look.name, label)}
                // Said once for every section with this heading, so all of them are let go.
                onClick={() => releaseClaim({ ...claim, blockId: undefined })}
              >
                {copy.huddle.claim.release}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function filterClaimGroups(groups: readonly ClaimGroup[], query: string): ClaimGroup[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) {
    return [...groups];
  }

  return groups
    .map((group) => {
      const doesAgentMatch = group.look.name.toLowerCase().includes(normalizedQuery);
      const matchingClaims = doesAgentMatch ? group.claims : group.claims.filter((claim) => partLabel(claim.part).toLowerCase().includes(normalizedQuery));

      return { ...group, claims: matchingClaims };
    })
    .filter((group) => group.claims.length > 0);
}

function ClaimPopoverBody({
  claims,
  groups,
  filterQuery,
  onFilterChange,
  onReleaseAll,
  onJump
}: {
  claims: readonly Claim[];
  groups: readonly ClaimGroup[];
  filterQuery: string;
  onFilterChange: (value: string) => void;
  onReleaseAll: () => void;
  onJump?: (claim: Claim) => void;
}) {
  const filteredGroups = filterClaimGroups(groups, filterQuery);

  return (
    <PopoverContent align="start" side="bottom" collisionPadding={8} class="w-[340px] max-w-[calc(100vw-2rem)] overflow-hidden p-0 sm:w-[380px]">
      <div class="flex items-center justify-between gap-2 border-b bg-muted/40 px-3 py-2">
        <div class="flex min-w-0 items-center gap-2">
          <span class="text-xs font-semibold text-foreground">{copy.huddle.claim.activeEdits}</span>
          <span class="rounded-full border bg-card px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
            {copy.huddle.claim.lockedCount(claims.length)}
          </span>
        </div>
        {claims.length > 1 && (
          <button type="button" class="shrink-0 cursor-pointer text-xs font-medium text-destructive hover:underline" onClick={onReleaseAll}>
            {copy.huddle.claim.releaseAll}
          </button>
        )}
      </div>

      {claims.length > 6 && (
        <div class="border-b px-2.5 py-2">
          <div class="relative">
            <Search size={13} class="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <input
              type="text"
              value={filterQuery}
              onInput={(e) => onFilterChange((e.currentTarget as HTMLInputElement).value)}
              placeholder={copy.huddle.claim.filterPlaceholder}
              class="w-full rounded-md border bg-muted/40 py-1 pl-7 pr-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none"
            />
          </div>
        </div>
      )}

      <div class="scroll-y max-h-[300px] divide-y">
        {filteredGroups.length === 0 ? (
          <div class="px-3 py-4 text-center text-xs text-muted-foreground">{copy.huddle.claim.noMatching}</div>
        ) : (
          filteredGroups.map((group) => <ClaimGroupRow key={group.actor} group={group} isMultiAgent={groups.length > 1} onJump={onJump} />)
        )}
      </div>

      {onJump && <div class="border-t bg-muted/40 px-3 py-1.5 text-[11px] text-muted-foreground">{copy.huddle.claim.clickToJump}</div>}
    </PopoverContent>
  );
}

/** Compact toolbar presence pill showing active agent edits, with a grouped popover for navigation and bulk release. */
export function ClaimNote({ artifactId, class: cls, onJump }: { artifactId: number; class?: string; onJump?: (claim: Claim) => void }) {
  const threadId = usePaneThreadId();
  const [isOpen, setIsOpen] = useState(false);
  const [filterQuery, setFilterQuery] = useState('');

  // Two sections with one heading read the same, so they are said once.
  const claims = [...new Map(claimsOn(threadId, artifactId).map((claim) => [`${claim.part}:${claim.actor}`, claim])).values()];
  if (!claims.length) {
    return null;
  }

  const groups = groupClaimsByActor(claims);
  const handleOpenChange = (nextOpen: boolean) => {
    setIsOpen(nextOpen);
    if (!nextOpen) {
      setFilterQuery('');
    }
  };

  const handleJump = onJump
    ? (claim: Claim) => {
        onJump(claim);
        setIsOpen(false);
      }
    : undefined;

  const handleReleaseAll = () => {
    releaseClaims(claims);
    setIsOpen(false);
  };

  return (
    <div class={cn('flex min-w-0 items-center', cls)} aria-live="polite">
      <Popover open={isOpen} onOpenChange={handleOpenChange}>
        <ClaimTrigger groups={groups} claims={claims} isOpen={isOpen} />
        <ClaimPopoverBody
          claims={claims}
          groups={groups}
          filterQuery={filterQuery}
          onFilterChange={setFilterQuery}
          onReleaseAll={handleReleaseAll}
          onJump={handleJump}
        />
      </Popover>
    </div>
  );
}
