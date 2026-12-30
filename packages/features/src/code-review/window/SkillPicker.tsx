import { Check, Plus, X } from 'lucide-react';
import { cn } from '@mempengy/feature-api/renderer';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@mempengy/ui/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@mempengy/ui/components/ui/popover';
import type { ReviewSkillItem } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';

/** The skills picked for a review as chips you can remove, and a "+ Skill" that opens a searchable list of the rest. */
export function SkillPicker({ skills, selectedIds, onToggle }: { skills: ReviewSkillItem[]; selectedIds: string[]; onToggle: (id: string) => void }) {
  const selected = skills.filter((skill) => selectedIds.includes(skill.id));

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {selected.map((skill) => (
        <span key={skill.id} className="cr-chip-in inline-flex h-7 items-center gap-1.5 rounded-full border bg-card pl-2.5 pr-1 text-xs">
          <span className="max-w-40 truncate">{skill.name}</span>
          <span className="tabular-nums text-muted-foreground">{`+${skill.estimatedTokens}t`}</span>
          <button
            type="button"
            aria-label={copy.confirmReview.removeSkill(skill.name)}
            onClick={() => onToggle(skill.id)}
            className="grid size-5 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X size={11} />
          </button>
        </span>
      ))}
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={skills.length === 0}
            className="inline-flex h-7 items-center gap-1 rounded-full border border-dashed px-2.5 text-xs text-muted-foreground transition-colors hover:border-solid hover:bg-accent hover:text-foreground disabled:opacity-50"
          >
            <Plus size={12} />
            {copy.confirmReview.addSkill}
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-96">
          <Command>
            <CommandInput placeholder={copy.confirmReview.searchSkills(skills.length)} />
            <CommandList>
              <CommandEmpty>{copy.confirmReview.noSkillMatch}</CommandEmpty>
              {skills.slice(0, 80).map((skill) => {
                const isSelected = selectedIds.includes(skill.id);

                return (
                  <CommandItem
                    key={skill.id}
                    value={`${skill.name} ${skill.description}`}
                    onSelect={() => onToggle(skill.id)}
                    className={cn('items-start', isSelected && 'bg-accent/50')}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium">{skill.name}</span>
                        <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{`+${skill.estimatedTokens}t`}</span>
                      </div>
                      <div className="truncate text-[11px] text-muted-foreground">{skill.description}</div>
                    </div>
                    {isSelected && <Check size={13} className="mt-0.5 shrink-0 text-primary" />}
                  </CommandItem>
                );
              })}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  );
}
