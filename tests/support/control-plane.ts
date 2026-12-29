// A control-plane server for containers on a real port, with stand-ins for what starts containers and for the services behind the gateway.
import { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFeatureDatabases } from '@mempengy/core/contrib-host/host';
import { createContainerControlPlane, type ControlPlaneParts } from '@mempengy/core/container/control/control-plane';
import { CONTAINER_PATHS, CONTAINER_PROTOCOL_VERSION, type JoinAnswer } from '@mempengy/core/container/protocol';
import { DATA_INTERFACE_VERSION, decodeMessage, encodeMessage, type DataResponse } from '@mempengy/core/data/wire';
import { GitCredentials } from '@mempengy/core/git-credentials';
import { GitApprovals } from '@mempengy/core/git-egress/approvals';
import type { ProvisionStart } from '@mempengy/core/provisioning/types';
import type { Cipher } from '@mempengy/core/settings';
import { scopeBlobsToOwner } from '@mempengy/core/owned-stores';
import { storageRegistry } from '@mempengy/core/storage';
import { mainFeatures } from '@mempengy/features/main';
import { openControlDatabase } from './control-database';
import { openFeatureDatabases } from './db-fixture';
import { databaseFor } from './postgres';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

export const testCipher: Cipher = {
  available: () => true,
  encrypt: (plain) => Buffer.from(`sealed:${plain}`).toString('base64'),
  decrypt: (sealed) => Buffer.from(sealed, 'base64').toString('utf8').slice('sealed:'.length)
};

export async function listen(handle: (incoming: IncomingMessage, response: ServerResponse) => void): Promise<{ url: string; server: Server }> {
  const server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });

  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

export async function startControlPlane(database: string, overrides: Partial<ControlPlaneParts> = {}) {
  const { appDb, backend } = await openControlDatabase(database);
  const dir = mkdtempSync(join(tmpdir(), 'pengy-control-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  // Where a server keeps features' tables: on PostgreSQL in the same database as everything else, so a write's transaction covers them.
  const openFeature = databaseFor(database) ? backend.openFeature.bind(backend) : openFeatureDatabases(join(dir, 'databases'));
  const started: ProvisionStart[] = [];
  const sent: { ownerId: string; senderId: string | null; channel: string; payload: unknown }[] = [];
  // Set below, before any request can arrive.
  // oxlint-disable-next-line prefer-const
  let plane: ReturnType<typeof createContainerControlPlane>;
  const { url, server } = await listen((incoming, response) => {
    if (!plane.routes.handle(incoming, response)) {
      response.writeHead(404).end();
    }
  });
  server.on('upgrade', (incoming, socket, head) => {
    if (!plane.routes.upgrade(incoming, socket, head)) {
      socket.destroy();
    }
  });
  const gitCredentials = new GitCredentials(appDb, testCipher);
  const gitApprovals = new GitApprovals();
  plane = createContainerControlPlane({
    appDb,
    features: mainFeatures,
    featureDatabases: createFeatureDatabases(openFeature),
    rootBlobs: scopeBlobsToOwner(storageRegistry.createLazyBlobStore('memory:')),
    cipher: testCipher,
    provisioner: { id: 'stand-in', profiles: () => [], start: async (request) => void started.push(request), stopAll: () => undefined },
    server: { serverId: 'one', serverUrl: url },
    sendToWindows: (ownerId, senderId, channel, payload) => void sent.push({ ownerId, senderId, channel, payload }),
    addresses: { allowedInternalHosts: ['127.0.0.1'] },
    gitCredentials,
    gitApprovals,
    ...overrides
  });
  cleanups.push(() => plane.close());

  return { ...plane, appDb, openFeature, url, started, sent, gitCredentials, gitApprovals };
}

export type TestControlPlane = Awaited<ReturnType<typeof startControlPlane>>;

/** A container that has joined, and asks as one does. */
export async function joinContainer(plane: TestControlPlane, ownerId: string) {
  const start = await plane.leases.start(ownerId, { serverId: 'one', serverUrl: plane.url });
  assert.ok(start.isStarted, 'the user already has a container');

  return containerWith(plane.url, start.joinToken);
}

export async function containerWith(url: string, joinToken: string) {
  const joined = await fetch(`${url}${CONTAINER_PATHS.join}`, {
    method: 'POST',
    body: JSON.stringify({ joinToken, protocolVersion: CONTAINER_PROTOCOL_VERSION, imageVersion: 'test' })
  });
  assert.equal(joined.status, 200);
  const answer = (await joined.json()) as JoinAnswer;
  const headers = { authorization: `Bearer ${answer.credential}` };
  const request = (path: string, init: RequestInit = {}) => fetch(`${url}${path}`, { ...init, headers: { ...headers, ...(init.headers as object) } });
  const ask = async (operation: string, args: unknown[], writeId?: string): Promise<DataResponse> => {
    const response = await request(CONTAINER_PATHS.operations, {
      method: 'POST',
      body: encodeMessage({ version: DATA_INTERFACE_VERSION, operation, args, writeId })
    });
    assert.equal(response.status, 200, await response.clone().text());

    return decodeMessage(await response.text()) as DataResponse;
  };

  const value = async <Result>(operation: string, args: unknown[], writeId?: string): Promise<Result> => {
    const response = await ask(operation, args, writeId);
    assert.ok(response.isOk, `${operation}: ${response.isOk ? '' : response.error.message}`);

    return response.value as Result;
  };

  return { ...answer, headers, request, ask, value };
}
