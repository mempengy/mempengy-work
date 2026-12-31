import { errorMessage } from '@mempengy/shared/errors';
import { copy } from '@mempengy/themes/active';

const CLOUD_HTTP_RE = /^Cloud request failed \((\d{3})\)(?::\s*(.+))?$/i;
const TRANSIENT_MESSAGE_RE = /^(?:Cloud request timed out|Could not connect to cloud|Cloud is unavailable|fetch failed|network error)/i;

function rawIpcMessage(e: unknown): string {
  return errorMessage(e).replace(/^Error invoking remote method '[^']+': (?:[A-Za-z]*Error: )?/, '');
}

/** True when an error reflects a temporary reachability/timeout blip rather than a permanent user error. */
export function isTransientCloudError(e: unknown): boolean {
  const raw = rawIpcMessage(e).trim();
  const match = CLOUD_HTTP_RE.exec(raw);
  if (match) {
    const status = Number(match[1]);

    return status === 502 || status === 503 || status === 504 || status === 429;
  }

  return TRANSIENT_MESSAGE_RE.test(raw) || /\b(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)\b/i.test(raw);
}

/** An error from a call to the main process, stripped of Electron's wrapper and translated from raw cloud HTTP codes. */
export function ipcErrorMessage(e: unknown, cloudName?: string): string {
  const raw = rawIpcMessage(e);
  const errors = copy.sidebar.footer.cloudRequestErrors;

  if (/^Cloud request timed out$/i.test(raw.trim())) {
    return errors.timedOut(cloudName);
  }

  const match = CLOUD_HTTP_RE.exec(raw.trim());
  if (!match) {
    return raw;
  }

  const status = Number(match[1]);
  const detail = match[2]?.trim();

  if (status === 502 || status === 503 || status === 504) {
    return errors.unavailable(cloudName);
  }

  if (status === 429) {
    return errors.rateLimited;
  }

  if (status === 403) {
    return detail || errors.forbidden;
  }

  if (status >= 500) {
    return detail || errors.serverError(cloudName);
  }

  return detail || errors.serverError(cloudName);
}
