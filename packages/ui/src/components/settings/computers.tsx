import { useEffect, useState } from 'preact/hooks';
import type { ComputeJoin, ComputeRuntimeInfo } from '@mempengy/shared/ipc/settings';
import { errorMessage } from '@mempengy/shared/errors';
import { api } from '@/api';
import { notice } from '@/state';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Dot } from './shared';
import { copy } from '@mempengy/themes/active';

/** The command to run on the computer being joined. The credential is in the environment, not the command line, so it stays out of the process list. */
export const joinCommand = (join: ComputeJoin, serverUrl: string) => `PENGY_COMPUTE_CREDENTIAL='${join.credential}' mempengy compute --hub ${serverUrl}`;

function ComputerRow({ runtime, isBusy, onRemove }: { runtime: ComputeRuntimeInfo; isBusy: boolean; onRemove: () => void }) {
  const text = copy.settings.advanced.computers;

  return (
    <div class="flex items-center gap-3 rounded-lg border bg-card px-3.5 py-3">
      <Dot on={runtime.isConnected} />
      <span class="min-w-0 flex-1 break-words text-xs">
        {runtime.label}
        <span class="ml-2 text-muted-foreground">{runtime.isConnected ? text.connected : text.offline}</span>
      </span>
      <Button size="sm" variant="outline" disabled={isBusy} onClick={onRemove}>
        {text.remove}
      </Button>
    </div>
  );
}

/** The computers that serve this person's folders and commands from their own machines, and how to add one. Shown when the app talks to a server. */
export function ComputersSection() {
  const text = copy.settings.advanced.computers;
  const [runtimes, setRuntimes] = useState<ComputeRuntimeInfo[]>([]);
  const [label, setLabel] = useState('');
  const [joined, setJoined] = useState<ComputeJoin | null>(null);
  const [isBusy, setBusy] = useState(false);
  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
      notice.value = null;
    } catch (e) {
      notice.value = errorMessage(e);
    } finally {
      setBusy(false);
    }
  };

  const refresh = async () => setRuntimes(await api.compute.list());

  useEffect(() => {
    void attempt(refresh);
    // Whether a computer has connected changes without a click, so look again now and then while the section is open.
    const timer = setInterval(() => void refresh().catch(() => undefined), 5000);

    return () => clearInterval(timer);
  }, []);

  return (
    <section>
      <h4 class="text-[13px] font-medium">{text.title}</h4>
      <p class="mt-0.5 text-xs text-muted-foreground">{text.detail}</p>
      <div class="mt-3 space-y-2">
        {runtimes.map((runtime) => (
          <ComputerRow
            key={runtime.runtimeId}
            runtime={runtime}
            isBusy={isBusy}
            onRemove={() =>
              void attempt(async () => {
                await api.compute.remove(runtime.runtimeId);
                await refresh();
              })
            }
          />
        ))}
        <div class="flex items-center gap-2">
          <Input value={label} placeholder={text.namePlaceholder} onInput={(e) => setLabel((e.target as HTMLInputElement).value)} />
          <Button
            size="sm"
            disabled={isBusy || !label.trim()}
            onClick={() =>
              void attempt(async () => {
                setJoined(await api.compute.join(label.trim()));
                setLabel('');
                await refresh();
              })
            }
          >
            {text.add}
          </Button>
        </div>
        {joined && (
          <div class="enter rounded-lg border bg-card px-3.5 py-3">
            <p class="text-xs text-muted-foreground">{text.runThis}</p>
            <code class="mt-2 block select-all break-all rounded bg-muted px-2 py-1.5 text-xs">{joinCommand(joined, window.location.origin)}</code>
            <p class="mt-2 text-xs text-muted-foreground">{text.shownOnce}</p>
            <Button class="mt-2" size="sm" variant="outline" onClick={() => setJoined(null)}>
              {text.done}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
