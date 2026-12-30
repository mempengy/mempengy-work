import { Check, Copy } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ToolViewProps } from '@mempengy/feature-api/renderer';
import { Button } from '@mempengy/ui/components/ui/button';
import { cn } from '@mempengy/feature-api/renderer';
import { copy } from '@mempengy/shared/features/meeting/copy';
import { isWorking, type MeetingTimes } from '@mempengy/shared/features/meeting/shared';

/** An hour's background: everyone at work, this place at work, or neither. */
function hourColor(isShared: boolean, local: number) {
  if (isShared) {
    return 'bg-primary/70';
  }

  return isWorking(local) ? 'bg-primary/20' : 'bg-muted';
}

export default function MeetingCard({ output }: ToolViewProps) {
  const { date, places, shared } = useMemo(() => JSON.parse(output) as MeetingTimes, [output]);
  const [hour, setHour] = useState(shared[0] ?? 9);
  const [copied, setCopied] = useState(false);
  const slots = places.map((place) => copy.slot(place.name, place.times[hour]));
  const day = new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  const copyTime = async () => {
    await navigator.clipboard.writeText(`${day}: ${slots.join(', ')}`);
    setCopied(true);
  };

  return (
    <section className="rounded-xl border bg-card p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-[13px] font-medium">{copy.title}</h3>
        <span className="text-xs text-muted-foreground">{day}</span>
      </div>
      <div className="mt-3 flex flex-col gap-2">
        {places.map((place, row) => (
          <div key={place.name} className="flex items-center gap-3">
            <div className="w-28 shrink-0">
              <div className="truncate text-[13px]">{place.name}</div>
              <div className="text-xs tabular-nums text-muted-foreground">{copy.time(place.times[hour])}</div>
            </div>
            <div className="grid flex-1 grid-cols-[repeat(24,minmax(0,1fr))] gap-px">
              {place.times.map((local, column) => (
                <button
                  key={column}
                  type="button"
                  tabIndex={row === 0 ? 0 : -1}
                  aria-label={copy.slot(place.name, local)}
                  aria-pressed={column === hour}
                  onClick={() => {
                    setHour(column);

                    return setCopied(false);
                  }}
                  className={cn('h-7 rounded-[3px] transition-colors', hourColor(shared.includes(column), local), column === hour && 'ring-2 ring-foreground')}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-3 flex items-center justify-between gap-3 border-t pt-3">
        <div className="min-w-0 text-[13px] tabular-nums">
          {!shared.length && <div className="text-muted-foreground">{copy.none}</div>}
          {slots.join(' · ')}
        </div>
        <Button variant="ghost" size="sm" onClick={() => void copyTime()}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
          {copied ? copy.copied : copy.copy}
        </Button>
      </div>
    </section>
  );
}
