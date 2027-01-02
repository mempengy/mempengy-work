import { cn } from '@mempengy/feature-api/renderer';

/** A short row of mutually exclusive choices, such as a list filter. */
export function SegmentedControl<Value extends string>({
  value,
  options,
  onChange,
  label
}: {
  value: Value;
  options: ReadonlyArray<{ value: Value; label: string }>;
  onChange: (value: Value) => void;
  label: string;
}) {
  return (
    <div className="inline-flex shrink-0 rounded-md bg-secondary p-0.5" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            'rounded px-2.5 py-1 text-xs font-medium transition-colors',
            value === option.value ? 'bg-background text-foreground shadow-card' : 'text-muted-foreground hover:text-foreground'
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
