import { Monitor } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import { highRiskApps, type AccessScope } from '../../../src/shared/computer';
import type { Decision } from '../../../src/shared/events';
import type { ComputerPermission, ComputerStatus } from '../../../src/shared/ipc';
import type { ApprovalSlotProps } from '../../../src/renderer/src/chat-slots';
import { decideThread } from '../../../src/renderer/src/agent';
import { personaName } from '../../../src/renderer/src/state';
import { computerClient } from '../../../src/renderer/src/state/computer';
import { Button } from '../../../src/renderer/src/components/ui/button';
import { copy } from '../../../src/themes/active';
import { usePaneThreadId } from '../../../src/renderer/src/pane-context';

/** The macOS permissions still missing, looked at again whenever the user comes back from System Settings. */
function useMissingPermissions(): ComputerPermission[] {
  const [status, setStatus] = useState<ComputerStatus | null>(null);
  useEffect(() => {
    const refresh = () => void computerClient.status().then(setStatus);
    refresh();
    window.addEventListener('focus', refresh);

    return () => window.removeEventListener('focus', refresh);
  }, []);

  return status?.supported ? (['accessibility', 'screen'] as const).filter((permission) => !status[permission]) : [];
}

function MissingPermissions() {
  const missing = useMissingPermissions();

  return (
    <>
      {missing.map((permission) => (
        <div key={permission} class="flex items-center gap-2 text-xs text-muted-foreground">
          <span class="min-w-0 flex-1">{copy.chat.computerAccess.missing(copy.settings.computer[permission])}</span>
          <Button size="sm" variant="outline" onClick={() => void computerClient.openPermission(permission)}>
            {copy.settings.computer.openSystem}
          </Button>
        </div>
      ))}
    </>
  );
}

/** The agent asks for the computer: how long to allow it for, or not at all. */
export function ComputerAccessCard({ threadId, call }: ApprovalSlotProps) {
  const { args } = call;
  const paneThreadId = usePaneThreadId();
  const send = (decision: Decision) => void decideThread(threadId ?? paneThreadId, [decision]);
  const allow = (scope: AccessScope) => {
    // The app records it as the run resumes; saved from here as well, so Settings shows it at once.
    if (scope === 'always') {
      void computerClient.setMode('always');
    }

    send({ type: 'approve', computer: scope });
  };

  const reason = typeof args.reason === 'string' ? args.reason : '';
  const apps = Array.isArray(args.apps) ? args.apps.filter((app): app is string => typeof app === 'string') : [];
  const risky = highRiskApps(args.high_risk_apps);
  const words = copy.chat.computerAccess;

  return (
    <div class="relative space-y-2 overflow-hidden rounded-lg border border-warning/35 bg-card p-3.5 pl-4 shadow-card">
      <div class="pointer-events-none absolute inset-y-0 left-0 w-[3px] bg-warning" />
      <div class="flex items-center gap-2 font-medium">
        <Monitor size={14} />
        <span>{words.title(personaName())}</span>
      </div>
      {reason && <p>“{reason}”</p>}
      {risky.length > 0 && (
        <div class="space-y-0.5 text-xs">
          <p class="break-all font-medium text-danger">{words.highRisk(risky.join(', '))}</p>
          <p class="text-muted-foreground">{words.highRiskWarning}</p>
        </div>
      )}
      <div class="space-y-0.5 text-xs text-muted-foreground">
        {apps.length > 0 && <p>{words.apps(apps.join(', '))}</p>}
        <p>{words.scope}</p>
        <p>{words.images}</p>
      </div>
      <MissingPermissions />
      <div class="flex flex-wrap gap-2 pt-1">
        <Button size="sm" onClick={() => allow('turn')}>
          {words.once}
        </Button>
        <Button size="sm" variant="outline" onClick={() => allow('chat')}>
          {words.chat}
        </Button>
        {risky.length === 0 && (
          <Button size="sm" variant="outline" onClick={() => allow('always')}>
            {words.always}
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          class="hover:border-danger/40 hover:bg-danger/5 hover:text-danger"
          onClick={() => send({ type: 'reject', message: 'The user did not allow this. Do not try to reach the app another way.' })}
        >
          {words.deny}
        </Button>
      </div>
    </div>
  );
}
