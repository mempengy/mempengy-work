import { ChevronRight, CircleAlert } from 'lucide-react';
import { useState } from 'react';
import { copy } from '@mempengy/themes/active';
import { ipcErrorMessage } from '@/lib/errors';
import { cn } from '@/lib/utils';

export interface ConnectErrorInfo {
  title: string;
  body: string;
  detail: string | null;
}

export type ConnectErrorKind = 'invalidUrl' | 'certificate' | 'timeout' | 'notCloud' | 'unreachable' | 'generic';

/** Which kind of failure a raw IPC or network error is. */
export function classifyConnectError(error: unknown): ConnectErrorKind {
  const lower = ipcErrorMessage(error).trim().toLowerCase();
  if (/invalid url|https|protocol|malformed/.test(lower)) {
    return 'invalidUrl';
  }

  if (/cert_|certificate|tls|ssl|self-signed|unable to verify/.test(lower)) {
    return 'certificate';
  }

  if (/timed out|timeout|took too long|cancel|expired|aborted/.test(lower)) {
    return 'timeout';
  }

  if (/404|not found|unexpected response|discovery|json|html|compatible/.test(lower)) {
    return 'notCloud';
  }

  if (/fetch failed|can.t reach|enotfound|econnrefused|ehostunreach|enetunreach|econnreset|network|dns|socket/.test(lower)) {
    return 'unreachable';
  }

  return 'generic';
}

/** Maps raw IPC/network failures from connecting a cloud into plain, actionable language. */
export function describeConnectError(error: unknown, host: string): ConnectErrorInfo {
  const detail = ipcErrorMessage(error).trim() || null;
  const messages = copy.sidebar.footer.connectErrors;
  const byKind: Record<ConnectErrorKind, { title: string; body: string }> = {
    invalidUrl: { title: messages.invalidUrlTitle, body: messages.invalidUrlBody },
    certificate: { title: messages.certificateTitle, body: messages.certificateBody },
    timeout: { title: messages.timeoutTitle, body: messages.timeoutBody },
    notCloud: { title: messages.notCloudTitle(host), body: messages.notCloudBody },
    unreachable: { title: messages.unreachableTitle(host), body: messages.unreachableBody },
    generic: { title: messages.genericTitle(host), body: messages.genericBody }
  };

  return { ...byKind[classifyConnectError(error)], detail };
}

/** The same failures for signing in again to a cloud that is already saved, where the address is not in doubt. */
export function describeReconnectError(error: unknown, host: string): { title: string; body: string } {
  const messages = copy.sidebar.footer.reconnectErrors;
  const byKind: Record<ConnectErrorKind, { title: string; body: string }> = {
    invalidUrl: { title: messages.genericTitle(host), body: messages.genericBody },
    certificate: { title: messages.certificateTitle(host), body: messages.certificateBody },
    timeout: { title: messages.timeoutTitle(host), body: messages.timeoutBody },
    notCloud: { title: messages.notCloudTitle(host), body: messages.notCloudBody },
    unreachable: { title: messages.unreachableTitle(host), body: messages.unreachableBody },
    generic: { title: messages.genericTitle(host), body: messages.genericBody }
  };

  return byKind[classifyConnectError(error)];
}

export function ConnectCloudErrorCallout({ error }: { error: ConnectErrorInfo }) {
  const [isDetailsOpen, setIsDetailsOpen] = useState(false);

  return (
    <div role="alert" className="enter space-y-1.5 rounded-md border border-danger/30 bg-danger/[0.07] px-3 py-2.5 text-xs">
      <div className="flex items-start gap-2">
        <CircleAlert size={14} className="mt-0.5 shrink-0 text-danger" />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="font-medium text-foreground">{error.title}</div>
          <p className="leading-relaxed text-muted-foreground">{error.body}</p>
        </div>
      </div>
      {error.detail && (
        <div className="pl-5.5 pt-0.5">
          <button
            type="button"
            aria-expanded={isDetailsOpen}
            onClick={() => setIsDetailsOpen((open) => !open)}
            className="inline-flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
          >
            <ChevronRight size={12} className={cn('transition-transform duration-150', isDetailsOpen && 'rotate-90')} />
            <span>{copy.sidebar.footer.connectErrors.technicalDetails}</span>
          </button>
          {isDetailsOpen && (
            <div className="enter mt-1.5 select-text break-all rounded-sm border bg-background/80 px-2 py-1.5 font-mono text-[11px] text-muted-foreground">
              {error.detail}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
