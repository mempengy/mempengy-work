import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { DockerProvisioner } from '@mempengy/core/provisioning/docker-provisioner';
import { inClusterOptions, KubernetesProvisioner } from '@mempengy/core/provisioning/kubernetes-provisioner';
import type { ProvisionStart } from '@mempengy/core/provisioning/types';

interface Recorded {
  method: string;
  path: string;
  authorization?: string;
  body: unknown;
}

const request: ProvisionStart = {
  ownerId: 'alice@example.com',
  workspaceId: 'w1',
  profile: 'large',
  label: 'Started',
  hubUrl: 'http://hub:47800',
  joinToken: 'pgj_secret'
};

/** A server that records each call and answers from `answer`; it listens on a unix socket or an ephemeral port. */
async function fakeApi(listenOn: string | number, answer: (call: Recorded) => { status: number; body?: unknown }) {
  const calls: Recorded[] = [];
  const server: Server = createServer(async (incoming: IncomingMessage, outgoing) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) {
      chunks.push(chunk as Buffer);
    }

    const text = Buffer.concat(chunks).toString('utf8');
    const call: Recorded = {
      method: incoming.method ?? '',
      path: incoming.url ?? '',
      authorization: incoming.headers.authorization,
      body: text ? JSON.parse(text) : undefined
    };
    calls.push(call);
    const reply = answer(call);
    outgoing.writeHead(reply.status, { 'Content-Type': 'application/json' });
    outgoing.end(reply.body === undefined ? '' : JSON.stringify(reply.body));
  });
  await new Promise<void>((resolve) => (typeof listenOn === 'string' ? server.listen(listenOn, resolve) : server.listen(listenOn, '127.0.0.1', resolve)));

  return {
    calls,
    server,
    port: typeof listenOn === 'number' ? (server.address() as { port: number }).port : 0,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

const folder = mkdtempSync(join(tmpdir(), 'provisioners-'));
after(() => rmSync(folder, { recursive: true, force: true }));

describe('the Docker provisioner', () => {
  it('creates and starts a container with the token in its environment, sized by the profile and named without the owner', async () => {
    const socketPath = join(folder, 'docker.sock');
    const engine = await fakeApi(socketPath, () => ({ status: 201, body: { Id: 'abc123def456' } }));
    const provisioner = new DockerProvisioner({
      image: 'compute:1',
      socketPath,
      network: 'pengy',
      labels: { team: 'research' },
      profiles: [{ id: 'large', label: 'Large', memoryMb: 2048, cpus: 1.5 }]
    });

    await provisioner.start(request);

    const [create, start] = engine.calls;
    assert.equal(create.method, 'POST');
    assert.match(create.path, /^\/containers\/create\?name=pengy-compute-[0-9a-f]{12}-[0-9a-f]{6}$/);
    assert.doesNotMatch(create.path, /alice/);
    const body = create.body as { Image: string; Env: string[]; Labels: Record<string, string>; HostConfig: Record<string, unknown> };
    assert.equal(body.Image, 'compute:1');
    assert.deepEqual(body.Env.sort(), ['PENGY_HUB_URL=http://hub:47800', 'PENGY_JOIN_TOKEN=pgj_secret', 'PENGY_ROLES=compute']);
    assert.equal(body.Labels.team, 'research');
    assert.doesNotMatch(JSON.stringify(body.Labels), /alice/);
    assert.deepEqual(body.HostConfig, { AutoRemove: true, NetworkMode: 'pengy', Memory: 2048 * 1024 * 1024, NanoCpus: 1.5e9 });
    assert.equal(start.path, '/containers/abc123def456/start');
    assert.deepEqual(provisioner.profiles(), [{ id: 'large', label: 'Large' }]);

    provisioner.stopAll();
    await sleep(100);
    assert.equal(engine.calls.at(-1)?.path, '/containers/abc123def456/stop?t=5');
    await engine.close();
  });

  it('removes a container that did not start, and says what Docker said', async () => {
    const socketPath = join(folder, 'refusing.sock');
    const engine = await fakeApi(socketPath, (call) => {
      if (call.path.endsWith('/start')) {
        return { status: 500, body: { message: 'port is already allocated' } };
      }

      return call.method === 'DELETE' ? { status: 204 } : { status: 201, body: { Id: 'dead' } };
    });
    const provisioner = new DockerProvisioner({ image: 'compute:1', socketPath });

    await assert.rejects(provisioner.start(request), /port is already allocated/);
    assert.deepEqual(
      engine.calls.map((call) => `${call.method} ${call.path.split('?')[0].replace(/name=.*/, '')}`),
      ['POST /containers/create', 'POST /containers/dead/start', 'DELETE /containers/dead']
    );
    provisioner.stopAll();
    await sleep(50);
    assert.equal(engine.calls.length, 3, 'nothing was left to stop');
    await engine.close();
  });
});

describe('the Kubernetes provisioner', () => {
  it('creates a pod that never restarts, with no service account token, limits from the profile and the token in its environment', async () => {
    const api = await fakeApi(0, () => ({ status: 201, body: {} }));
    const provisioner = new KubernetesProvisioner({
      image: 'compute:1',
      namespace: 'work',
      baseUrl: `http://127.0.0.1:${api.port}`,
      token: 'service-account-token',
      profiles: [{ id: 'large', label: 'Large', memoryMb: 2048, cpus: 2 }],
      imagePullSecrets: ['registry'],
      nodeSelector: { pool: 'compute' }
    });

    await provisioner.start(request);

    const [create] = api.calls;
    assert.equal(create.path, '/api/v1/namespaces/work/pods');
    assert.equal(create.authorization, 'Bearer service-account-token');
    const pod = create.body as {
      metadata: { name: string; labels: Record<string, string> };
      spec: {
        restartPolicy: string;
        automountServiceAccountToken: boolean;
        nodeSelector: unknown;
        imagePullSecrets: unknown;
        containers: { env: { name: string; value: string }[]; resources: unknown }[];
      };
    };
    assert.match(pod.metadata.name, /^pengy-compute-[0-9a-f]{12}-[0-9a-f]{6}$/);
    assert.doesNotMatch(JSON.stringify(pod.metadata), /alice/);
    assert.equal(pod.spec.restartPolicy, 'Never');
    assert.equal(pod.spec.automountServiceAccountToken, false, 'the pod does not get the permission to make more pods');
    assert.deepEqual(pod.spec.nodeSelector, { pool: 'compute' });
    assert.deepEqual(pod.spec.imagePullSecrets, [{ name: 'registry' }]);
    assert.deepEqual(pod.spec.containers[0].resources, { limits: { memory: '2048Mi', cpu: '2' }, requests: { memory: '2048Mi', cpu: '2' } });
    assert.deepEqual(pod.spec.containers[0].env.map(({ name }) => name).sort(), ['PENGY_HUB_URL', 'PENGY_JOIN_TOKEN', 'PENGY_ROLES']);

    provisioner.stopAll();
    await sleep(100);
    assert.deepEqual(api.calls.at(-1), { ...api.calls.at(-1)!, method: 'DELETE', path: `/api/v1/namespaces/work/pods/${pod.metadata.name}` });
    await api.close();
  });

  it("reports the cluster's refusal, such as a missing permission", async () => {
    const api = await fakeApi(0, () => ({ status: 403, body: { message: 'pods is forbidden: cannot create resource "pods"' } }));
    const provisioner = new KubernetesProvisioner({ image: 'compute:1', namespace: 'work', baseUrl: `http://127.0.0.1:${api.port}`, token: 't' });

    await assert.rejects(provisioner.start(request), /pods is forbidden/);
    await api.close();
  });
});

describe('the Kubernetes provisioner in a cluster', () => {
  it("uses the pod's own namespace, token and API address, and an unset option does not wipe them out", () => {
    const serviceAccountDir = mkdtempSync(join(folder, 'account-'));
    writeFileSync(join(serviceAccountDir, 'namespace'), 'pengy\n');
    writeFileSync(join(serviceAccountDir, 'token'), 'pod-token\n');
    writeFileSync(join(serviceAccountDir, 'ca.crt'), 'certificate');
    const environment = { KUBERNETES_SERVICE_HOST: '10.43.0.1', KUBERNETES_SERVICE_PORT: '443' };

    // What the server passes when the administrator gave no namespace: the key is there, its value is not.
    const read = inClusterOptions(
      { image: 'compute:1', namespace: undefined, profiles: undefined, nodeSelector: undefined },
      { serviceAccountDir, environment }
    );
    assert.equal(read.namespace, 'pengy');
    assert.equal(read.token, 'pod-token');
    assert.equal(read.baseUrl, 'https://10.43.0.1:443');
    assert.equal(read.image, 'compute:1');

    assert.equal(inClusterOptions({ image: 'compute:1', namespace: 'work' }, { serviceAccountDir, environment }).namespace, 'work', 'a given namespace wins');
    assert.throws(() => inClusterOptions({ image: 'compute:1' }, { serviceAccountDir, environment: {} }), /Not running in a cluster/);
  });
});
