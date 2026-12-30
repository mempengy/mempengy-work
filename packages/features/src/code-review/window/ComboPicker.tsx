import { Check, ChevronsUpDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { cn } from '@mempengy/feature-api/renderer';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@mempengy/ui/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@mempengy/ui/components/ui/popover';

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
  className: cls
}: {
  icon?: ReactNode;
  selectedLabel: string;
  value: string;
  groups: ComboGroup[];
  searchPlaceholder: string;
  emptyText: string;
  onSelect: (value: string) => void;
  footer?: ReactNode;
  className?: string;
}) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            'flex h-8 min-w-0 items-center gap-2 rounded-lg border bg-card px-2.5 text-left text-[13px] transition-[background-color,border-color] duration-150 hover:bg-accent/50',
            isOpen && 'border-foreground/25 bg-accent/40',
            cls
          )}
        >
          {icon && <span className="shrink-0 text-muted-foreground">{icon}</span>}
          <span className="min-w-0 flex-1 truncate">{selectedLabel}</span>
          <ChevronsUpDown size={13} className={cn('shrink-0 transition-colors', isOpen ? 'text-foreground' : 'text-muted-foreground')} />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-80">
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
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {item.hint && <span className="max-w-32 shrink-0 truncate text-[11px] text-muted-foreground">{item.hint}</span>}
                    {item.value === value && <Check size={13} className="shrink-0" />}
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
