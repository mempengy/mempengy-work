import { Check, ChevronRight } from 'lucide-preact';
import type { CatalogPlugin } from '../../../../shared/ipc';
import { cn } from '@/lib/utils';
import { Badge } from '../ui/badge';
import { copy } from '../../../../themes/active';

/** How a plugin is named and drawn, in lists and on its own page. */

const MARK_TONES = [
  'bg-tag-1/15 text-tag-1-foreground',
  'bg-tag-2/15 text-tag-2-foreground',
  'bg-tag-3/15 text-tag-3-foreground',
  'bg-tag-4/15 text-tag-4-foreground',
  'bg-tag-5/15 text-tag-5-foreground',
  'bg-tag-6/15 text-tag-6-foreground',
  'bg-tag-7/15 text-tag-7-foreground',
  'bg-tag-8/15 text-tag-8-foreground'
];

function markTone(name: string) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }

  return MARK_TONES[hash % MARK_TONES.length];
}

const UPPER_WORDS = new Set(['pr', 'api', 'mcp', 'sql', 'cli', 'ci', 'cd', 'ai', 'ui', 'ux', 'sdk']);

export function formatPluginTitle(name: string, displayName?: string) {
  if (displayName) {
    return displayName;
  }

  return name
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => (UPPER_WORDS.has(word.toLowerCase()) ? word.toUpperCase() : word[0].toUpperCase() + word.slice(1)))
    .join(' ');
}

export function formatCategory(category: string) {
  return category ? category[0].toUpperCase() + category.slice(1) : category;
}

export const Mark = ({ name }: { name: string }) => (
  <div class={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[13px] font-semibold uppercase', markTone(name))}>
    {name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2)}
  </div>
);

/** What the right end of a plugin's row says about it. */
function rowStatus(plugin: CatalogPlugin, isUnavailable: boolean) {
  if (plugin.updateAvailable) {
    return <span class="rounded-md bg-primary px-2 py-1 font-medium text-primary-foreground">{copy.common.update}</span>;
  }

  if (plugin.installed) {
    return (
      <span class="flex items-center gap-1 font-medium text-success">
        <Check size={13} />
        {copy.settings.plugins.isInstalled}
      </span>
    );
  }

  return isUnavailable ? (
    <Badge title={plugin.unsupported}>{copy.settings.plugins.unavailable}</Badge>
  ) : (
    <ChevronRight size={15} class="text-muted-foreground/40 transition-[color,transform] group-hover:translate-x-0.5 group-hover:text-muted-foreground" />
  );
}

export function PluginRow({ p, onOpen }: { p: CatalogPlugin; onOpen: () => void }) {
  const title = formatPluginTitle(p.name, p.displayName);
  const unavailable = !!p.unsupported && !p.installed;
  const body = (
    <>
      <Mark name={title} />
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="truncate text-[13px] font-medium">{title}</span>
          {p.category && <Badge>{formatCategory(p.category)}</Badge>}
        </div>
        <div class="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{p.description || copy.settings.plugins.noDescription}</div>
        {unavailable && <div class="mt-1 text-[11px] text-muted-foreground/90">{p.unsupported}</div>}
        <div class="mt-1 text-[11px] text-muted-foreground/80">{[p.author, p.version && copy.common.version(p.version)].filter(Boolean).join(' · ')}</div>
      </div>
      <div class="shrink-0 self-center text-xs">{rowStatus(p, unavailable)}</div>
    </>
  );
  if (unavailable) {
    return (
      <div role="group" aria-label={title} class="flex h-full w-full items-start gap-3 rounded-lg border bg-card/60 px-3.5 py-3 text-left opacity-65">
        {body}
      </div>
    );
  }

  return (
    <button
      class="group flex h-full w-full items-start gap-3 rounded-lg border bg-card px-3.5 py-3 text-left transition-colors hover:border-primary/35 hover:bg-accent/40"
      onClick={onOpen}
    >
      {body}
    </button>
  );
}
