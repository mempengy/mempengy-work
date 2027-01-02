import { useEffect, useState } from 'react';
import type { CliStatus } from '@mempengy/shared/ipc';
import { errorMessage } from '@mempengy/shared/errors';
import { api } from '@/api';
import { notice } from '@/state';
import { Button } from '../ui/button';
import { Dot } from './shared';
import { copy, theme } from '@mempengy/themes/active';

function describe({ state, path }: CliStatus): string {
  const text = copy.settings.advanced.cli;
  if (state === 'installed') {
    return text.installed(path);
  }

  if (state === 'elsewhere') {
    return text.elsewhere(path);
  }

  if (state === 'blocked') {
    return text.blocked(path);
  }

  return state === 'unavailable' ? text.unavailable : text.missing;
}

/** Installs or removes the `mempengy` shell command. Shown on macOS only. */
export function CommandLineSection() {
  const [status, setStatus] = useState<CliStatus | null>(null);
  const [isBusy, setBusy] = useState(false);
  const run = async (request: Promise<CliStatus>) => {
    setBusy(true);
    try {
      setStatus(await request);
      notice.value = null;
    } catch (e) {
      notice.value = errorMessage(e);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => void run(api.cli.status()), []);
  if (!status || status.state === 'unsupported') {
    return null;
  }

  const text = copy.settings.advanced.cli;

  return (
    <section>
      <h4 className="text-[13px] font-medium">{text.title}</h4>
      <p className="mt-0.5 text-xs text-muted-foreground">{text.detail(theme.brand.appName)}</p>
      <div className="mt-3 flex items-center gap-3 rounded-lg border bg-card px-3.5 py-3">
        <Dot on={status.state === 'installed'} />
        <span className="min-w-0 flex-1 break-words text-xs text-muted-foreground">{describe(status)}</span>
        {status.state === 'installed' && (
          <Button size="sm" variant="outline" disabled={isBusy} onClick={() => void run(api.cli.uninstall())}>
            {text.remove}
          </Button>
        )}
        {(status.state === 'missing' || status.state === 'elsewhere') && (
          <Button size="sm" disabled={isBusy} onClick={() => void run(api.cli.install())}>
            {status.state === 'missing' ? text.install : text.replace}
          </Button>
        )}
      </div>
    </section>
  );
}
