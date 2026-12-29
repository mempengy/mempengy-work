// An answer passed back to a container, for the gateway and the git address: as it arrives, at the pace the container reads, with
// nothing in it that was put on the request.
import type { IncomingHttpHeaders, IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import { pipeline, Transform, type Duplex, type Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate, createZstdDecompress } from 'node:zlib';
import { isRecord } from '@mempengy/shared/guards';
import type { Redactor } from './redact';
import { ContainerRefusal } from './refusal';

export const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade'];
const DROPPED = new Set([...HOP_BY_HOP, 'set-cookie', 'set-cookie2', 'www-authenticate', 'proxy-authenticate', 'authorization', 'x-api-key', 'x-goog-api-key']);
/** An error longer than this is cut short. */
const MAX_ERROR_BYTES = 64 * 1024;

const DECODERS: Record<string, () => Duplex> = {
  gzip: createGunzip,
  'x-gzip': createGunzip,
  deflate: createInflate,
  br: createBrotliDecompress,
  zstd: createZstdDecompress
};

/** The headers without those of the connection they came on and those in `dropped`. */
export function without(headers: IncomingHttpHeaders, dropped: ReadonlySet<string>): OutgoingHttpHeaders {
  // Headers that `connection` names belong to that connection only.
  const named = new Set(
    String(headers.connection ?? '')
      .split(',')
      .map((name) => name.trim().toLowerCase())
  );

  return Object.fromEntries(Object.entries(headers).filter(([name]) => !dropped.has(name) && !named.has(name)));
}

export interface Relay {
  redactor: Redactor;
  /** Sees the answer as it passes, decoded. */
  tap?: (chunk: Buffer) => void;
  /** For a secret that was put on: the service's words about it are not passed on. */
  isRefusalRewritten?: boolean;
  /** No word of the service's error is passed on. */
  isErrorHidden?: boolean;
  /** Where the answer came from, to name it. */
  host: string;
  /** For a short answer that is changed before it is passed on: held whole, up to `limit`. */
  rewriteBody?: { limit: number; rewrite: (body: Buffer) => Buffer };
  /** Changes a header before it is passed on. */
  rewriteHeader?: (name: string, value: string) => string;
}

async function readSome(source: Readable, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of source) {
      chunks.push(chunk as Buffer);
      size += (chunk as Buffer).length;
      if (size >= limit) {
        break;
      }
    }
  } catch {
    // Cut off: what came is what there is.
  }

  return Buffer.concat(chunks).subarray(0, limit);
}

/** Of a refusal only its short machine words are kept: its sentence may quote part of the key. */
function refusalBody(status: number, body: Buffer, host: string, redactor: Redactor): string {
  let error: unknown;
  try {
    error = (JSON.parse(body.toString('utf8')) as { error?: unknown }).error;
  } catch {
    error = undefined;
  }

  const word = (value: unknown) => (typeof value === 'string' && /^[A-Za-z0-9_.-]{1,80}$/.test(value) ? redactor.text(value) : undefined);
  const details = isRecord(error) ? error : {};

  return JSON.stringify({
    error: { message: `${host} refused the key or sign-in that is saved for it (${status}).`, type: word(details.type), code: word(details.code) }
  });
}

/** The answer decoded, so that it can be read for secrets and tokens. */
function decodersOf(answer: IncomingMessage, host: string): Duplex[] {
  const encodings = String(answer.headers['content-encoding'] ?? '')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name && name !== 'identity');

  return encodings.reverse().map((name) => {
    if (!Object.hasOwn(DECODERS, name)) {
      throw new ContainerRefusal('unavailable', `${host} answered in a form that cannot be read.`);
    }

    return DECODERS[name]();
  });
}

const tapStream = (tap: (chunk: Buffer) => void) =>
  new Transform({
    transform: (chunk: Buffer, _encoding, callback) => {
      tap(chunk);
      callback(null, chunk);
    }
  });

function headersOf(answer: IncomingMessage, { redactor, rewriteHeader }: Relay): OutgoingHttpHeaders {
  const headers = without(answer.headers, DROPPED);
  for (const [name, value] of Object.entries(headers)) {
    const rewrite = (text: string) => redactor.text(rewriteHeader?.(name, text) ?? text);
    headers[name] = Array.isArray(value) ? value.map(rewrite) : rewrite(String(value));
  }

  return headers;
}

/** An answer whose body is changed, so read whole first. */
async function sendRewritten(source: Readable, response: ServerResponse, headers: OutgoingHttpHeaders, relay: Relay): Promise<void> {
  const { limit, rewrite } = relay.rewriteBody!;
  const read = await readSome(source, limit + 1);
  if (read.length > limit) {
    throw new ContainerRefusal('unavailable', `${relay.host} answered with more than can be passed on.`);
  }

  // Addresses are rewritten before anything is masked, so that what is taken out is not left masked.
  const bytes = Buffer.from(relay.redactor.text(rewrite(read).toString('utf8')));
  delete headers['content-encoding'];
  response.writeHead(response.statusCode, { ...headers, 'content-length': bytes.length });
  response.end(bytes);
}

/** An error, held up to a limit, with nothing in it that was put on the request. */
async function sendError(source: Readable, response: ServerResponse, headers: OutgoingHttpHeaders, relay: Relay): Promise<void> {
  const { redactor, host, isErrorHidden } = relay;
  const status = response.statusCode;
  const read = await readSome(source, MAX_ERROR_BYTES);
  const isRewritten = !!relay.isRefusalRewritten && (status === 401 || status === 403);
  let body = isRewritten ? Buffer.from(refusalBody(status, read, host, redactor)) : redactor.parts(read);
  if (isErrorHidden) {
    body = Buffer.from(JSON.stringify({ error: { message: `Managed provider request failed (${status})`, type: 'upstream_error' } }));
  }

  delete headers['content-encoding'];
  const type = isRewritten || isErrorHidden ? { 'content-type': 'application/json' } : {};
  response.writeHead(status, { ...headers, ...type, 'content-length': body.length });
  response.end(body);
}

/** Passes the answer on. Settles when the answer has gone or either side has closed. */
export async function relayAnswer(answer: IncomingMessage, response: ServerResponse, relay: Relay): Promise<void> {
  const { redactor, tap } = relay;
  const status = answer.statusCode ?? 502;
  const headers = headersOf(answer, relay);
  const isHead = response.req.method === 'HEAD';
  const isRead = !redactor.isEmpty || !!tap || !!relay.rewriteBody || status >= 400;
  const decoders = isRead && !isHead ? decodersOf(answer, relay.host) : [];
  if (decoders.length) {
    delete headers['content-encoding'];
    delete headers['content-length'];
  }

  const decoded = (): Readable => decoders.reduce<Readable>((source, decoder) => pipeline(source, decoder, () => undefined), answer);
  if (relay.rewriteBody && status < 400) {
    response.statusCode = status;
    await sendRewritten(decoded(), response, headers, relay);

    return;
  }

  if (status >= 400 && !isHead) {
    response.statusCode = status;
    await sendError(decoded(), response, headers, relay);
    answer.destroy();

    return;
  }

  response.writeHead(status, headers);
  response.flushHeaders();
  const steps = [...decoders, ...(tap ? [tapStream(tap)] : []), ...(redactor.isEmpty ? [] : [redactor.stream()])];
  // A side that closes or breaks closes the other at once, and a slow reader slows the sender.
  await new Promise<void>((resolve) => pipeline([answer, ...steps, response], () => resolve()));
}
