import { cn } from '@mempengy/feature-api/renderer';

const PLANS = [
  ['Starter', '$0'],
  ['Business', '$24'],
  ['Enterprise', 'Custom']
] as const;

/** Stands in for the native browser view when the app runs in a plain web page (no Electron), so the tab can still be designed. */
export function FakeBrowserPage() {
  return (
    <div className="relative flex-1 overflow-hidden border-2 border-primary bg-white text-neutral-800 shadow-sm">
      <div className="absolute left-3 top-3 z-10 flex items-center gap-1.5 rounded-full bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground">
        <span className="size-1.5 animate-pulse rounded-full bg-white" /> Agent is controlling this tab
      </div>
      <div className="px-10 pb-6 pt-16 text-center">
        <div className="text-2xl font-bold">Simple, transparent pricing</div>
        <div className="mt-1 text-sm text-neutral-500">Pick the plan that fits your team</div>
        <div className="mt-6 grid grid-cols-3 gap-3 text-left">
          {PLANS.map(([name, price], i) => (
            <div key={name} className={cn('rounded-lg border p-3', i === 1 && 'border-2 border-sky-500 ring-4 ring-amber-300/60')}>
              <div className="text-xs text-neutral-500">{name}</div>
              <div className="mt-1 text-xl font-bold">{price}</div>
              <div className="mt-2 space-y-1 text-[11px] text-neutral-500">
                <div>Unlimited projects</div>
                <div>Priority support</div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
