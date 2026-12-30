import { cn } from '@/lib/utils';

/** An on/off switch with proper semantics. */
export function Switch({
  on,
  onChange,
  label,
  disabled,
  className: cls
}: {
  on: boolean;
  onChange: (isOn: boolean) => void;
  label: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={cn('relative h-5 w-9 shrink-0 rounded-full border transition-colors disabled:opacity-40', on ? 'border-primary bg-primary' : 'bg-muted', cls)}
    >
      <span
        className={cn(
          'absolute left-0.5 top-0.5 h-3.5 w-3.5 rounded-full bg-on-color shadow transition-transform duration-200 ease-[var(--ease)]',
          on && 'translate-x-4'
        )}
      />
    </button>
  );
}
