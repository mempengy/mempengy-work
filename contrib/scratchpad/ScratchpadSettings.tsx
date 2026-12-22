import { Switch } from '@/components/ui/switch';
import { copy } from './copy';
import { enabled, setEnabled } from './state';

export function ScratchpadSettings() {
  return (
    <div class="flex items-center gap-3.5 rounded-xl border bg-card px-4 py-3.5">
      <div class="min-w-0 flex-1">
        <div class="text-[13px] font-medium">{copy.enable}</div>
        <div class="mt-0.5 text-xs leading-relaxed text-muted-foreground">{copy.enableDetail}</div>
      </div>
      <Switch on={enabled.value} onChange={(on) => void setEnabled(on)} label={copy.enable} />
    </div>
  );
}
