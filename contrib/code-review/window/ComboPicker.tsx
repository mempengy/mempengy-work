import { Check, ChevronsUpDown } from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { cn } from '../../../src/feature-api/renderer';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

export interface ComboItem {
  value: string;
  label: string;
  hint?: string;
}

export interface ComboGroup {
  heading?: string;
  items: ComboItem[];
}

/** A button that opens a searchable list: for a repository, a branch, a server. Replaces a native select that cannot search or group. */
export function ComboPicker({
  icon,
  selectedLabel,
  value,
  groups,
  searchPlaceholder,
  emptyText,
  onSelect,
  footer,
  isMono = false,
  class: cls
}: {
  icon?: ComponentChildren;
  selectedLabel: string;
  value: string;
  groups: ComboGroup[];
  searchPlaceholder: string;
  emptyText: string;
  onSelect: (value: string) => void;
  footer?: ComponentChildren;
  isMono?: boolean;
  class?: string;
}) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          class={cn('flex h-9 min-w-0 items-center gap-2 rounded-lg border bg-card px-3 text-left text-[13px] transition-colors hover:bg-accent/50', cls)}
        >
          {icon && <span class="shrink-0 text-muted-foreground">{icon}</span>}
          <span class={cn('min-w-0 flex-1 truncate', isMono && 'font-mono text-xs')}>{selectedLabel}</span>
          <ChevronsUpDown size={13} class="shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent class="w-80">
        <Command>
          <CommandInput placeholder={searchPlaceholder} />
          <CommandList>
            <CommandEmpty>{emptyText}</CommandEmpty>
            {groups.map((group, index) => (
              <CommandGroup key={group.heading ?? index} heading={group.heading}>
                {group.items.map((item) => (
                  <CommandItem
                    key={item.value}
                    value={`${item.label} ${item.hint ?? ''}`}
                    onSelect={() => {
                      onSelect(item.value);
                      setIsOpen(false);
                    }}
                  >
                    <span class={cn('min-w-0 flex-1 truncate', isMono && 'font-mono text-xs')}>{item.label}</span>
                    {item.hint && <span class="max-w-32 shrink-0 truncate text-[11px] text-muted-foreground">{item.hint}</span>}
                    {item.value === value && <Check size={13} class="shrink-0" />}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
          {footer}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
