import { Brain } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import { type MemoryNote } from '../../../../shared/ipc';
import { ago, personaName } from '@/state';
import { Button } from '../ui/button';
import { Alert } from '../ui/alert';
import { api } from '@/api';
import { ConfirmRemove, errText } from './shared';
import { copy } from '../../../../themes/active';

export function ForgetAll({ onConfirm }: { onConfirm: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) {
      return;
    }

    const t = setTimeout(() => setArmed(false), 3000);

    return () => clearTimeout(t);
  }, [armed]);

  return armed ? (
    <Button
      size="sm"
      variant="danger"
      onClick={() => {
        setArmed(false);

        return onConfirm();
      }}
      onBlur={() => setArmed(false)}
      autofocus
    >
      {copy.settings.memory.confirmForget}
    </Button>
  ) : (
    <Button size="sm" variant="ghost" onClick={() => setArmed(true)}>
      {copy.settings.memory.forgetAll}
    </Button>
  );
}

export function Memory() {
  const [notes, setNotes] = useState<MemoryNote[] | null>(null);
  const [err, setErr] = useState('');
  const run = async (p: Promise<MemoryNote[]>) => {
    try {
      setNotes(await p);
      setErr('');
    } catch (e) {
      setErr(errText(e));
    }
  };

  useEffect(() => void run(api.memory.list()), []);
  if (!notes) {
    return <div class="py-6 text-center text-xs text-muted-foreground">{err || copy.common.loading}</div>;
  }

  return (
    <div class="grid gap-3">
      {err && <Alert icon={false}>{err}</Alert>}
      {notes.length === 0 ? (
        <div class="flex flex-col items-center gap-2 rounded-lg border border-dashed px-6 py-10 text-center">
          <Brain size={22} class="text-muted-foreground" />
          <div class="text-[13px] font-medium">{copy.settings.memory.empty}</div>
          <div class="max-w-sm text-xs text-muted-foreground">{copy.settings.memory.emptyDetail(personaName())}</div>
        </div>
      ) : (
        <>
          <div class="grid gap-1.5">
            {notes.map((n) => (
              <div key={n.id} class="flex items-center gap-3 rounded-lg border bg-card px-3.5 py-2.5">
                <div class="min-w-0 flex-1">
                  <div class="select-text text-[13px]">{n.text}</div>
                  <div class="text-[11px] text-muted-foreground">{ago(n.at)}</div>
                </div>
                <ConfirmRemove label={copy.settings.memory.forget} onConfirm={() => void run(api.memory.remove(n.id))} />
              </div>
            ))}
          </div>
          <div class="flex justify-end">
            <ForgetAll onConfirm={() => void run(api.memory.clear())} />
          </div>
        </>
      )}
    </div>
  );
}
