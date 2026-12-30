import { request as requestHttp, type IncomingMessage } from 'node:http';
import { request as requestHttps } from 'node:https';

/** Where an API is: a unix socket (the Docker engine), or an http(s) address (the Kubernetes API server). */
export interface ApiTarget {
  socketPath?: string;
  /** Such as `https://10.0.0.1:443`. Ignored with a socket path. */
  baseUrl?: string;
  /** Sent as `Authorization: Bearer`. */
  token?: string;
  /** Certificates to trust for an https address, such as the cluster's. */
  ca?: string | Buffer;
  timeoutMs?: number;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

/** The message an API gave for a refusal, from its JSON body (`message`) or else its text. */
function messageOf(status: number, text: string): string {
  try {
    const parsed = JSON.parse(text) as { message?: unknown };
    if (typeof parsed.message === 'string' && parsed.message) {
      return parsed.message;
    }
  } catch {
    // Not JSON.
  }

  return text.trim().slice(0, 300) || `status ${status}`;
}

/** One JSON call. Resolves with the parsed body (or nothing when there is none); a status of 400 or more rejects with an `ApiError`. */
export function callApi<Result = unknown>(target: ApiTarget, method: string, path: string, body?: unknown): Promise<Result | undefined> {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const url = target.socketPath ? undefined : new URL(path, target.baseUrl);
  const headers: Record<string, string | number> = { Accept: 'application/json' };
  if (payload !== undefined) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = Buffer.byteLength(payload);
  }

  if (target.token) {
    headers['Authorization'] = `Bearer ${target.token}`;
  }

  const send = url?.protocol === 'https:' ? requestHttps : requestHttp;

  return new Promise((resolve, reject) => {
    const outgoing = send(
      url
        ? { protocol: url.protocol, hostname: url.hostname, port: url.port || undefined, path: url.pathname + url.search, method, headers, ca: target.ca }
        : { socketPath: target.socketPath, path, method, headers },
      (response: IncomingMessage) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          const status = response.statusCode ?? 0;
          if (status >= 400) {
            reject(new ApiError(status, messageOf(status, text)));

            return;
          }

          try {
            resolve(text.trim() ? (JSON.parse(text) as Result) : undefined);
          } catch {
            resolve(undefined);
          }
        });
      }
    );
    outgoing.setTimeout(target.timeoutMs ?? 30_000, () => outgoing.destroy(new Error('The API did not answer in time.')));
    outgoing.on('error', reject);
    outgoing.end(payload);
  });
}
