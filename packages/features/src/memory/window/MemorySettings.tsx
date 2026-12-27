import { Brain } from 'lucide-preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { ago, ConfirmRemove, contribClient, useSettingsScope, errText } from '@mempengy/feature-api/renderer';
import { copy as sharedCopy } from '@mempengy/shared/feature-api/shared';
import { Alert } from '@mempengy/ui/components/ui/alert';
import { Button } from '@mempengy/ui/components/ui/button';
import type { MemoryNote } from '@mempengy/shared/features/memory/common/note';
import { copy } from '@mempengy/shared/features/memory/copy';
import { memoryContract } from '@mempengy/shared/features/memory/shared';

/** Forget every note, after a second press within three seconds. */
function ForgetAll({ onConfirm }: { onConfirm: () => void }) {
  const [isArmed, setArmed] = useState(false);
  useEffect(() => {
    if (!isArmed) {
      return;
    }

    const timer = setTimeout(() => setArmed(false), 3000);

    return () => clearTimeout(timer);
  }, [isArmed]);

  return isArmed ? (
    <Button
      size="sm"
      variant="danger"
      onClick={() => {
        setArmed(false);
        onConfirm();
      }}
      onBlur={() => setArmed(false)}
      autofocus
    >
      {copy.settings.confirmForget}
    </Button>
  ) : (
    <Button size="sm" variant="ghost" onClick={() => setArmed(true)}>
      {copy.settings.forgetAll}
    </Button>
  );
}

/** The Memory page in Settings: what the app remembers about the user, each note with a way to forget it. */
export function MemorySettings() {
  const { placeId, personaName } = useSettingsScope();
  const notesClient = useMemo(() => contribClient(memoryContract, placeId), [placeId]);
  const [notes, setNotes] = useState<MemoryNote[] | null>(null);
  const [error, setError] = useState('');
  const run = async (request: Promise<MemoryNote[]>) => {
    try {
      setNotes(await request);
      setError('');
    } catch (e) {
      setError(errText(e));
    }
  };

  useEffect(() => void run(notesClient.list()), [notesClient]);
  if (!notes) {
    return <div class="py-6 text-center text-xs text-muted-foreground">{error || sharedCopy.common.loading}</div>;
  }

  return (
    <div class="grid gap-3">
      {error && <Alert icon={false}>{error}</Alert>}
      {notes.length === 0 ? (
        <div class="flex flex-col items-center gap-2 rounded-lg border border-dashed px-6 py-10 text-center">
          <Brain size={22} class="text-muted-foreground" />
          <div class="text-[13px] font-medium">{copy.settings.empty}</div>
          <div class="max-w-sm text-xs text-muted-foreground">{copy.settings.emptyDetail(personaName())}</div>
        </div>
      ) : (
        <>
          <div class="grid gap-1.5">
            {notes.map((note) => (
              <div key={note.id} class="flex items-center gap-3 rounded-lg border bg-card px-3.5 py-2.5">
                <div class="min-w-0 flex-1">
                  <div class="select-text text-[13px]">{note.text}</div>
                  <div class="text-[11px] text-muted-foreground">{ago(note.at)}</div>
                </div>
                <ConfirmRemove label={copy.settings.forget} onConfirm={() => void run(notesClient.remove(note.id))} />
              </div>
            ))}
          </div>
          <div class="flex justify-end">
            <ForgetAll onConfirm={() => void run(notesClient.clear())} />
          </div>
        </>
      )}
    </div>
  );
}
