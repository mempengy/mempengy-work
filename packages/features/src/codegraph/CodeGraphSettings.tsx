import { useEffect, useState } from 'react';
import { RotateCw } from 'lucide-react';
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
    <div className="space-y-4">
      <div className="space-y-3 rounded-xl border bg-card px-4 py-3.5">
        <div>
          <div className="text-[13px] font-medium">{copy.dirLabel}</div>
          <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{copy.dirDetail}</div>
        </div>
        <div className="flex items-center gap-2">
          <Input
            value={draft}
            placeholder={copy.dirPlaceholder}
            aria-label={copy.dirLabel}
            className="max-w-xs font-mono text-xs"
            onChange={(event) => {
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
        {error && <div className="text-xs text-destructive">{error}</div>}
        {!error && draft.trim() && !valid && <div className="text-xs text-destructive">{copy.dirInvalid}</div>}
      </div>
      {restartRequired && (
        <div className="flex items-start gap-2.5 rounded-lg bg-muted/60 px-3.5 py-3 text-xs leading-relaxed text-muted-foreground">
          <RotateCw size={14} className="mt-0.5 shrink-0 text-primary" />
          <span>{copy.restartNotice}</span>
        </div>
      )}
    </div>
  );
}
