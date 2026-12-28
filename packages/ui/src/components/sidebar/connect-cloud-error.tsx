import { ChevronRight, CircleAlert } from 'lucide-preact';
import { useState } from 'preact/hooks';
import { copy } from '@mempengy/themes/active';
import { ipcErrorMessage } from '@/lib/errors';
import { cn } from '@/lib/utils';

export interface ConnectErrorInfo {
  title: string;
  body: string;
  detail: string | null;
}

/** Maps raw IPC/network failures from connecting a cloud into plain, actionable language. */
export function describeConnectError(error: unknown, host: string): ConnectErrorInfo {
  const detail = ipcErrorMessage(error).trim();
  const lower = detail.toLowerCase();
  const messages = copy.sidebar.footer.connectErrors;

  if (/invalid url|https|protocol|malformed/.test(lower)) {
    return { title: messages.invalidUrlTitle, body: messages.invalidUrlBody, detail: detail || null };
  }

  if (/cert_|certificate|tls|ssl|self-signed|unable to verify/.test(lower)) {
    return { title: messages.certificateTitle, body: messages.certificateBody, detail: detail || null };
  }

  if (/timed out|timeout|took too long|cancel|expired|aborted/.test(lower)) {
    return { title: messages.timeoutTitle, body: messages.timeoutBody, detail: detail || null };
  }

  if (/404|not found|unexpected response|discovery|json|html|compatible/.test(lower)) {
    return { title: messages.notCloudTitle(host), body: messages.notCloudBody, detail: detail || null };
  }

  if (/fetch failed|can.t reach|enotfound|econnrefused|ehostunreach|enetunreach|econnreset|network|dns|socket/.test(lower)) {
    return { title: messages.unreachableTitle(host), body: messages.unreachableBody, detail: detail || null };
  }

  return { title: messages.genericTitle(host), body: messages.genericBody, detail: detail || null };
}

export function ConnectCloudErrorCallout({ error }: { error: ConnectErrorInfo }) {
  const [isDetailsOpen, setIsDetailsOpen] = useState(false);

  return (
    <div role="alert" class="enter space-y-1.5 rounded-md border border-danger/30 bg-danger/[0.07] px-3 py-2.5 text-xs">
      <div class="flex items-start gap-2">
        <CircleAlert size={14} class="mt-0.5 shrink-0 text-danger" />
        <div class="min-w-0 flex-1 space-y-0.5">
          <div class="font-medium text-foreground">{error.title}</div>
          <p class="leading-relaxed text-muted-foreground">{error.body}</p>
        </div>
      </div>
      {error.detail && (
        <div class="pl-5.5 pt-0.5">
          <button
            type="button"
            aria-expanded={isDetailsOpen}
            onClick={() => setIsDetailsOpen((open) => !open)}
            class="inline-flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
          >
            <ChevronRight size={12} class={cn('transition-transform duration-150', isDetailsOpen && 'rotate-90')} />
            <span>{copy.sidebar.footer.connectErrors.technicalDetails}</span>
          </button>
          {isDetailsOpen && (
            <div class="enter mt-1.5 select-text break-all rounded-sm border bg-background/80 px-2 py-1.5 font-mono text-[11px] text-muted-foreground">
              {error.detail}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
