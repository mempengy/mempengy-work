import { useState } from 'preact/hooks';
import { Sparkles } from 'lucide-preact';
import { guessField, pickLook } from '../../../../src/themes/avatar-looks';
import type { HatInput } from '../../../../src/shared/ipc';
import { EYEWEAR_IDS, HEADWEAR_IDS, OUTFIT_IDS, PROP_IDS, normalizeLook } from '../../../../src/themes/avatar-ids';
import { Avatar } from '../../../../src/themes/active-visuals';
import { copy } from '../../../../src/themes/active';
import { cn } from '@/lib/utils';
import { Button } from '../../../../src/renderer/src/components/ui/button';
import { colorOf } from '../../../../src/renderer/src/actors/colors';

const SLOTS = [
  // Glasses saved as headwear are worn as eyewear, so they are offered there only.
  { slot: 'headwear', label: copy.huddle.hats.headwear, ids: HEADWEAR_IDS.filter((id) => id !== 'glasses') },
  { slot: 'eyewear', label: copy.huddle.hats.eyewear, ids: EYEWEAR_IDS },
  { slot: 'outfit', label: copy.huddle.hats.outfit, ids: OUTFIT_IDS },
  { slot: 'prop', label: copy.huddle.hats.prop, ids: PROP_IDS }
] as const;

/** Dresses the expert: one slot at a time, each choice shown on its own penguin, or a whole look suggested from its name and role. */
export function LookPicker({ editing, onChange }: { editing: HatInput; onChange: (hat: HatInput) => void }) {
  const [open, setOpen] = useState<(typeof SLOTS)[number]['slot']>('headwear');
  const [roll, setRoll] = useState(0);
  const look = normalizeLook(editing.avatar ?? { headwear: 'none', outfit: 'none' });
  const { ids } = SLOTS.find((entry) => entry.slot === open)!;

  const suggest = () => {
    onChange({ ...editing, avatar: pickLook(guessField(editing.name, editing.short), editing.name.trim(), [look], roll) });
    setRoll(roll + 1);
  };

  return (
    <div class="space-y-2">
      <Button variant="outline" size="sm" type="button" onClick={suggest}>
        <Sparkles size={14} />
        {copy.huddle.hats.suggestLook}
      </Button>
      <div class="flex flex-wrap gap-1">
        {SLOTS.map((entry) => (
          <button
            key={entry.slot}
            type="button"
            aria-pressed={open === entry.slot}
            class={cn('rounded-md px-2 py-1 text-xs', open === entry.slot ? 'bg-muted text-foreground' : 'text-muted-foreground')}
            onClick={() => setOpen(entry.slot)}
          >
            {entry.label}
          </button>
        ))}
      </div>
      <div class="flex flex-wrap gap-1.5">
        {ids.map((id) => (
          <button
            key={`${open}-${id}`}
            type="button"
            title={id.replaceAll('-', ' ')}
            aria-label={id.replaceAll('-', ' ')}
            aria-pressed={look[open] === id}
            class={cn('rounded-full p-0.5', look[open] === id && 'ring-2 ring-foreground')}
            onClick={() => onChange({ ...editing, avatar: { ...look, [open]: id } })}
          >
            <Avatar color={colorOf(editing.color)} look={{ ...look, [open]: id }} size={40} />
          </button>
        ))}
      </div>
    </div>
  );
}
