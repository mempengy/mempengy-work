import type { IncomingMessage, ServerResponse } from 'node:http';
import type { BlobStore } from '@mempengy/core/storage';
import type { EventHub } from '@mempengy/core/platform/types';
import { requestClient } from '@mempengy/core/platform/node-platform';
import { parseModelLend, type ModelLend } from '@mempengy/shared/model-lend';
import { routingOf } from '@mempengy/shared/place-rpc';
import { encodeRpcValue, LATE_ANSWER_HEADER, type RpcRequest, type RpcResponse } from '@mempengy/shared/transport';
import { runAsUser } from '../identity';
import type { DesktopKeys } from '../byok';
import { carryingLend } from '../turn-keys';
import { replyInTime, type RpcAnswer } from '../late-answers';
import { failureOf, isBinaryResult, isSecurePairingRequest, LendRefused, MAX_RPC_BYTES, readBody, resolveBlobArgs, sendJson } from './utils';

export interface RpcRouteContext {
  handlers: Record<string, (senderId: string, ...args: unknown[]) => unknown>;
  blobs: BlobStore;
  events: EventHub;
  desktopKeys?: DesktopKeys;
  allowByokHttp: boolean;
}

type RpcUser = Parameters<typeof runAsUser>[0];
type RpcOutcome = { ok: true; channel: string; result: unknown } | { ok: false; status: number; body: RpcResponse };

/**
 * The key a call carries for its turn. Only a call that can use a model takes one, and only over a connection that keeps it private
 * (the same rule as lending a key to list models). A call that takes none says so, so the chat knows nobody is lending now.
 */
function lendOfCall(body: RpcRequest, { isPrivate, canLend }: { isPrivate: boolean; canLend: boolean }): { applies: boolean; lend?: ModelLend } {
  const usesModel = routingOf(body.channel)?.usesModel === true;
  if (body.lend === undefined) {
    return { applies: canLend && usesModel };
  }

  if (!usesModel || !canLend || !isPrivate) {
    throw new LendRefused('Key sharing requires an allowed connection, and a call that uses a model.');
  }

  try {
    return { applies: true, lend: parseModelLend(body.lend) };
  } catch {
    throw new LendRefused('Invalid key.');
  }
}

async function invokeRpc(request: IncomingMessage, user: RpcUser, senderId: string, context: RpcRouteContext): Promise<RpcOutcome> {
  const cleanupKeys: string[] = [];
  try {
    const raw = await readBody(request, MAX_RPC_BYTES);
    const body = JSON.parse(raw.toString('utf8')) as RpcRequest;
    const handler = context.handlers[body.channel];
    if (!handler) {
      return { ok: false, status: 404, body: { ok: false, error: `Unknown channel: ${body.channel}` } };
    }

    const { resolved, cleanupKeys: keys } = await runAsUser(user, () => resolveBlobArgs(Array.isArray(body.args) ? body.args : [], context.blobs));
    cleanupKeys.push(...keys);
    const { applies, lend } = lendOfCall(body, {
      canLend: !!context.desktopKeys,
      isPrivate: context.allowByokHttp || isSecurePairingRequest(request)
    });
    const call = () => requestClient.run(senderId, () => handler(senderId, ...resolved));
    const result = await runAsUser(user, () => (applies ? carryingLend(lend, call) : call()));

    return { ok: true, channel: body.channel, result };
  } catch (error) {
    const failure = failureOf(error);
    if (failure.status >= 500) {
      console.error('[rpc] POST /api/rpc failed:', error);
    }

    return { ok: false, status: failure.status, body: failure.body };
  } finally {
    await runAsUser(user, () => Promise.all(cleanupKeys.map((key) => context.blobs.delete(key).catch(() => undefined))));
  }
}

/** Handles `POST /api/rpc/binary`, streaming binary results directly without JSON encoding overhead. */
export async function handleBinaryRpc(request: IncomingMessage, response: ServerResponse, user: RpcUser, context: RpcRouteContext): Promise<void> {
  const senderId = String(request.headers['x-pengy-client-id'] ?? 'http');
  const outcome = await invokeRpc(request, user, senderId, context);
  if (!outcome.ok) {
    sendJson(response, outcome.status, outcome.body);

    return;
  }

  if (outcome.result === null || outcome.result === undefined) {
    response.writeHead(204);
    response.end();

    return;
  }

  if (!isBinaryResult(outcome.result)) {
    sendJson(response, 500, { ok: false, error: `Channel ${outcome.channel} did not return binary data` } satisfies RpcResponse);

    return;
  }

  response.writeHead(200, {
    'content-type': 'application/octet-stream',
    'content-length': outcome.result.byteLength
  });
  response.end(outcome.result);
}

/** Handles `POST /api/rpc`, supporting optional late-answer event streaming when `x-pengy-late-answer` is set. */
export async function handleJsonRpc(request: IncomingMessage, response: ServerResponse, user: RpcUser, context: RpcRouteContext): Promise<void> {
  const senderId = String(request.headers['x-pengy-client-id'] ?? 'http');
  const answer = async (): Promise<RpcAnswer> => {
    const outcome = await invokeRpc(request, user, senderId, context);

    return outcome.ok ? { status: 200, body: { ok: true, result: encodeRpcValue(outcome.result) } } : { status: outcome.status, body: outcome.body };
  };

  if (!request.headers[LATE_ANSWER_HEADER]) {
    const { status, body } = await answer();
    sendJson(response, status, body);

    return;
  }

  const runAsCaller = (send: () => void) => runAsUser(user, send);
  const { status, body, afterReply } = await replyInTime(answer(), { clientId: senderId, events: context.events, runAsCaller });
  sendJson(response, status, body);
  afterReply?.();
}
