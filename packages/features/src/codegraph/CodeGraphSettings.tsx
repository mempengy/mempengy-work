import { useEffect, useState } from 'preact/hooks';
import { RotateCw } from 'lucide-preact';
import { Button } from '@mempengy/ui/components/ui/button';
import { Input } from '@mempengy/ui/components/ui/input';
import { copy } from '@mempengy/shared/features/codegraph/copy';
import { DEFAULT_DIR_NAME, isValidDirName } from '@mempengy/shared/features/codegraph/shared';
import { useSettingsScope } from '@mempengy/feature-api/renderer';
import { codegraphSettings, setDirName } from './state';

export function CodeGraphSettings() {
  const { placeId } = useSettingsScope();
  const { dirName: current, restartRequired } = codegraphSettings.read(placeId);
  const [draft, setDraft] = useState(current);
  const [error, setError] = useState('');

  useEffect(() => {
    setDraft(current);
  }, [current]);

  const trimmed = draft.trim() || DEFAULT_DIR_NAME;
  const dirty = trimmed !== current;
  const valid = isValidDirName(trimmed);

  const save = async () => {
    if (!valid) {
      return void setError(copy.dirInvalid);
    }

    setError('');
    try {
      await setDirName(trimmed, placeId);
    } catch {
      setError(copy.dirInvalid);
    }
  };

  return (
    <div class="space-y-4">
      <div class="space-y-3 rounded-xl border bg-card px-4 py-3.5">
        <div>
          <div class="text-[13px] font-medium">{copy.dirLabel}</div>
          <div class="mt-0.5 text-xs leading-relaxed text-muted-foreground">{copy.dirDetail}</div>
        </div>
        <div class="flex items-center gap-2">
          <Input
            value={draft}
            placeholder={copy.dirPlaceholder}
            aria-label={copy.dirLabel}
            class="max-w-xs font-mono text-xs"
            onInput={(event) => {
              setDraft((event.target as HTMLInputElement).value);
              if (error) {
                setError('');
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && dirty) {
                void save();
              }
            }}
          />
          <Button size="sm" disabled={!dirty || !valid} onClick={() => void save()}>
            {copy.save}
          </Button>
        </div>
        {error && <div class="text-xs text-destructive">{error}</div>}
        {!error && draft.trim() && !valid && <div class="text-xs text-destructive">{copy.dirInvalid}</div>}
      </div>
      {restartRequired && (
        <div class="flex items-start gap-2.5 rounded-lg bg-muted/60 px-3.5 py-3 text-xs leading-relaxed text-muted-foreground">
          <RotateCw size={14} class="mt-0.5 shrink-0 text-primary" />
          <span>{copy.restartNotice}</span>
        </div>
      )}
    </div>
  );
}
