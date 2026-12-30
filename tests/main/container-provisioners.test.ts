import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { DockerProvisioner } from '@mempengy/core/provisioning/docker-provisioner';
import { inClusterOptions, KubernetesProvisioner } from '@mempengy/core/provisioning/kubernetes-provisioner';
import { AGENT_COMMAND, computeEnvironment } from '@mempengy/core/provisioning/compute-profiles';
import type { ProvisionStart } from '@mempengy/core/provisioning/types';

interface Recorded {
  method: string;
  path: string;
  authorization?: string;
  body: unknown;
}

function networkReply(call: Recorded, reply: { status: number; body?: unknown }) {
  if (call.method === 'GET' && /^\/networks\/[^/]+$/.test(call.path) && reply.status < 400 && !(reply.body as { Containers?: unknown })?.Containers) {
    return { status: 200, body: { Containers: {} } };
  }

  return reply;
}

const request: ProvisionStart = {
  role: 'agent',
  containerId: 'trial',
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
    let reply = networkReply(call, answer(call));
    if (
      call.method === 'GET' &&
      /^\/api\/v1\/namespaces\/[^/]+\/pods\/[^/?]+$/.test(call.path) &&
      reply.status < 400 &&
      !(reply.body as { metadata?: unknown })?.metadata
    ) {
      reply = { status: 404 };
    }

    outgoing.writeHead(reply.status, { 'Content-Type': 'application/json' });
    outgoing.end(reply.body === undefined ? '' : JSON.stringify(reply.body));
  });
  server.unref();
  await new Promise<void>((resolve) => (typeof listenOn === 'string' ? server.listen(listenOn, resolve) : server.listen(listenOn, '127.0.0.1', resolve)));

  return {
    calls,
    server,
    port: typeof listenOn === 'number' ? (server.address() as { port: number }).port : 0,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

const folder = mkdtempSync(join(tmpdir(), 'provisioners-'));
const workspaceName = (ownerId: string) => `workspace-${createHash('sha256').update(ownerId).digest('hex').slice(0, 16)}`;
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

    const [networkCreate, connectHub, create, start] = engine.calls;
    assert.equal(networkCreate.path, '/networks/create');
    assert.equal(connectHub.path, '/networks/workspace-trial/connect');
    assert.equal(create.method, 'POST');
    assert.equal(create.path, '/containers/create?name=workspace-trial');
    assert.doesNotMatch(create.path, /alice/);
    const body = create.body as { Image: string; Env: string[]; Labels: Record<string, string>; HostConfig: Record<string, unknown> };
    assert.equal(body.Image, 'compute:1');
    assert.deepEqual(body.Env.sort(), ['PENGY_CONTAINER_HUB_URL=http://hub:47800', 'PENGY_JOIN_TOKEN=pgj_secret', 'PENGY_WORKSPACE_ROOT=/workspace']);
    assert.equal(body.Labels.team, 'research');
    assert.doesNotMatch(JSON.stringify(body.Labels), /alice/);
    assert.doesNotMatch(JSON.stringify(body.HostConfig), /alice/);
    assert.deepEqual(body.HostConfig, {
      AutoRemove: true,
      NetworkMode: 'workspace-trial',
      Memory: 2048 * 1024 * 1024,
      NanoCpus: 1.5e9,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges'],
      PidsLimit: 4096,
      Init: true
    });
    assert.equal(start.path, '/containers/abc123def456/start');
    assert.deepEqual(provisioner.profiles(), [{ id: 'large', label: 'Large' }]);

    await provisioner.release('trial');
    assert.equal(engine.calls.at(-3)?.path, '/containers/workspace-trial?force=true');
    assert.equal(engine.calls.at(-1)?.path, '/networks/workspace-trial');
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
      engine.calls.map((call) => `${call.method} ${call.path.split('?')[0]}`),
      [
        'POST /networks/create',
        'POST /networks/workspace-trial/connect',
        'POST /containers/create',
        'POST /containers/dead/start',
        'DELETE /containers/dead',
        'GET /networks/workspace-trial',
        'DELETE /networks/workspace-trial'
      ]
    );
    await engine.close();
  });
});

describe('the Kubernetes provisioner', () => {
  it('uses the configured pod name prefix for creation', async () => {
    const api = await fakeApi(0, () => ({ status: 201, body: {} }));
    const provisioner = new KubernetesProvisioner({
      image: 'compute:1',
      namespace: 'work',
      baseUrl: `http://127.0.0.1:${api.port}`,
      token: 't',
      podNamePrefix: 'agent-'
    });
    await provisioner.start(request);
    const created = api.calls.find((call) => call.method === 'POST')!.body as { metadata: { name: string } };
    assert.equal(created.metadata.name, workspaceName(request.ownerId).replace(/^workspace-/, 'agent-'));
    await api.close();
  });

  it('uses the configured prefix to release and sweep pods with uid preconditions', async () => {
    const name = workspaceName(request.ownerId).replace(/^workspace-/, 'agent-');
    let isPresent = true;
    const api = await fakeApi(0, (call) => {
      if (call.path.includes('?labelSelector=')) {
        return { status: 200, body: { items: [{ metadata: { name, uid: 'terminal-uid' }, status: { phase: 'Failed' } }] } };
      }

      if (call.method === 'DELETE' && call.path.endsWith(name)) {
        isPresent = false;
      }

      return call.method === 'GET' && call.path.endsWith(name) && isPresent
        ? { status: 200, body: { metadata: { uid: 'current-uid', labels: { 'mempengy/container-id': 'trial' } } } }
        : { status: 404 };
    });
    const provisioner = new KubernetesProvisioner({
      image: 'compute:1',
      namespace: 'work',
      baseUrl: `http://127.0.0.1:${api.port}`,
      token: 't',
      podNamePrefix: 'agent-'
    });
    await provisioner.release('trial', request.ownerId);
    await provisioner.sweep();
    const deletions = api.calls.filter((call) => call.method === 'DELETE' && call.path.endsWith(name));
    assert.deepEqual(
      deletions.map((call) => (call.body as { preconditions: { uid: string } }).preconditions.uid),
      ['current-uid', 'terminal-uid']
    );
    await api.close();
  });
  it('creates a pod that never restarts, with no service account token, limits from the profile and the token in its environment', async () => {
    const api = await fakeApi(0, () => ({ status: 201, body: {} }));
    const provisioner = new KubernetesProvisioner({
      image: 'compute:1',
      namespace: 'work',
      baseUrl: `http://127.0.0.1:${api.port}`,
      token: 'service-account-token',
      profiles: [{ id: 'large', label: 'Large', memoryMb: 2048, cpus: 2 }],
      imagePullSecrets: ['registry'],
      imagePullPolicy: 'Always',
      nodeSelector: { pool: 'compute' }
    });

    await provisioner.start(request);

    const create = api.calls.find((call) => call.method === 'POST')!;
    assert.equal(create.path, '/api/v1/namespaces/work/pods');
    assert.equal(create.authorization, 'Bearer service-account-token');
    const pod = create.body as {
      metadata: { name: string; labels: Record<string, string> };
      spec: {
        restartPolicy: string;
        automountServiceAccountToken: boolean;
        nodeSelector: unknown;
        imagePullSecrets: unknown;
        containers: { image: string; imagePullPolicy?: string; env: { name: string; value: string }[]; resources: unknown }[];
      };
    };
    assert.equal(pod.metadata.name, workspaceName(request.ownerId));
    assert.doesNotMatch(JSON.stringify(pod.metadata), /alice/);
    assert.equal(pod.spec.restartPolicy, 'Never');
    assert.equal(pod.spec.automountServiceAccountToken, false, 'the pod does not get the permission to make more pods');
    assert.deepEqual(pod.spec.nodeSelector, { pool: 'compute' });
    assert.deepEqual(pod.spec.imagePullSecrets, [{ name: 'registry' }]);
    assert.equal(pod.spec.containers[0].imagePullPolicy, 'Always');
    assert.deepEqual(pod.spec.containers[0].resources, { limits: { memory: '2048Mi', cpu: '2' }, requests: { memory: '2048Mi', cpu: '2' } });
    assert.deepEqual(pod.spec.containers[0].env.map(({ name }) => name).sort(), ['PENGY_CONTAINER_HUB_URL', 'PENGY_JOIN_TOKEN', 'PENGY_WORKSPACE_ROOT']);

    await provisioner.release('trial');
    assert.ok(api.calls.some((call) => call.method === 'DELETE' && call.path === '/api/v1/namespaces/work/pods/workspace-trial'));
    await api.close();
  });

  it("reports the cluster's refusal, such as a missing permission", async () => {
    const api = await fakeApi(0, () => ({ status: 403, body: { message: 'pods is forbidden: cannot create resource "pods"' } }));
    const provisioner = new KubernetesProvisioner({ image: 'compute:1', namespace: 'work', baseUrl: `http://127.0.0.1:${api.port}`, token: 't' });

    await assert.rejects(provisioner.start(request), /pods is forbidden/);
    await api.close();
  });

  it('releases a pod created under the previous agent name', async () => {
    const api = await fakeApi(0, (call) =>
      call.path.endsWith('/workspace-trial') ? { status: 404, body: { message: 'not found' } } : { status: 200, body: {} }
    );
    const provisioner = new KubernetesProvisioner({ image: 'compute:1', namespace: 'work', baseUrl: `http://127.0.0.1:${api.port}`, token: 't' });

    await provisioner.release('trial');
    assert.deepEqual(
      api.calls.filter((call) => call.method === 'DELETE').map((call) => call.path),
      ['/api/v1/namespaces/work/pods/workspace-trial', '/api/v1/namespaces/work/pods/pengy-agent-trial']
    );
    await api.close();
  });

  it('waits for an existing user pod to disappear before creating its replacement', async () => {
    const name = workspaceName(request.ownerId);
    let isPresent = true;
    const api = await fakeApi(0, (call) => {
      if (call.method === 'GET' && call.path.endsWith(name)) {
        return isPresent ? { status: 200, body: { metadata: { uid: 'old-uid', labels: { 'app.kubernetes.io/name': 'mempengy-compute' } } } } : { status: 404 };
      }

      if (call.method === 'DELETE') {
        isPresent = false;
      }

      return { status: 201, body: {} };
    });
    const provisioner = new KubernetesProvisioner({ image: 'compute:1', namespace: 'work', baseUrl: `http://127.0.0.1:${api.port}`, token: 't' });

    await provisioner.start(request);
    assert.deepEqual(
      api.calls.map((call) => call.method),
      ['GET', 'DELETE', 'GET', 'POST']
    );
    assert.deepEqual(api.calls[1].body, { apiVersion: 'v1', kind: 'DeleteOptions', preconditions: { uid: 'old-uid' } });
    const pod = api.calls[3].body as { metadata: { name: string; labels: Record<string, string> } };
    assert.equal(pod.metadata.name, name);
    assert.equal(pod.metadata.labels['mempengy/container-id'], request.containerId);
    await api.close();
  });

  it('refuses to replace an existing pod owned by a different owner', async () => {
    const name = workspaceName(request.ownerId);
    const api = await fakeApi(0, (call) =>
      call.method === 'GET' && call.path.endsWith(name)
        ? {
            status: 200,
            body: { metadata: { uid: 'other-uid', labels: { 'app.kubernetes.io/name': 'mempengy-compute', 'mempengy/owner': 'different-owner' } } }
          }
        : { status: 201, body: {} }
    );
    const provisioner = new KubernetesProvisioner({ image: 'compute:1', namespace: 'work', baseUrl: `http://127.0.0.1:${api.port}`, token: 't' });

    await assert.rejects(provisioner.start(request), /belongs to another owner/);
    assert.ok(!api.calls.some((call) => call.method === 'DELETE'));
    await api.close();
  });

  it('sets PENGY_USERNAME in the pod environment from username or identity attributes', async () => {
    const api = await fakeApi(0, () => ({ status: 201, body: {} }));
    const provisioner = new KubernetesProvisioner({ image: 'compute:1', namespace: 'work', baseUrl: `http://127.0.0.1:${api.port}`, token: 't' });

    await provisioner.start({ ...request, username: 'alice' });
    await provisioner.start({ ...request, identity: { groups: [], attributes: { username: 'alice-attr' } } });

    const envOf = (index: number) => {
      const created = api.calls.filter((call) => call.method === 'POST')[index].body as {
        spec: { containers: { env: { name: string; value: string }[] }[] };
      };

      return Object.fromEntries(created.spec.containers[0].env.map(({ name, value }) => [name, value]));
    };

    assert.equal(envOf(0).PENGY_USERNAME, 'alice');
    assert.equal(envOf(1).PENGY_USERNAME, 'alice-attr');
    await api.close();
  });

  it('does not release a replacement pod belonging to a newer lease', async () => {
    const name = workspaceName(request.ownerId);
    const api = await fakeApi(0, (call) =>
      call.method === 'GET' && call.path.endsWith(name)
        ? { status: 200, body: { metadata: { uid: 'new-uid', labels: { 'mempengy/container-id': 'new-lease' } } } }
        : { status: 404 }
    );
    const provisioner = new KubernetesProvisioner({ image: 'compute:1', namespace: 'work', baseUrl: `http://127.0.0.1:${api.port}`, token: 't' });

    await provisioner.release('old-lease', request.ownerId);
    assert.ok(!api.calls.some((call) => call.method === 'DELETE' && call.path.endsWith(name)));
    await api.close();
  });

  it('releases the current user pod only with its uid precondition', async () => {
    const name = workspaceName(request.ownerId);
    let isPresent = true;
    const api = await fakeApi(0, (call) => {
      if (call.method === 'DELETE' && call.path.endsWith(name)) {
        isPresent = false;
      }

      return call.method === 'GET' && call.path.endsWith(name) && isPresent
        ? { status: 200, body: { metadata: { uid: 'current-uid', labels: { 'mempengy/container-id': 'trial' } } } }
        : { status: 404 };
    });
    const provisioner = new KubernetesProvisioner({ image: 'compute:1', namespace: 'work', baseUrl: `http://127.0.0.1:${api.port}`, token: 't' });

    await provisioner.release('trial', request.ownerId);
    const deletion = api.calls.find((call) => call.method === 'DELETE' && call.path.endsWith(name));
    assert.deepEqual(deletion?.body, { apiVersion: 'v1', kind: 'DeleteOptions', preconditions: { uid: 'current-uid' } });
    await api.close();
  });

  it('deletes only terminal managed pods and protects replacements by uid', async () => {
    const pods = [
      { metadata: { name: 'workspace-one', uid: 'one' }, status: { phase: 'Succeeded' } },
      { metadata: { name: 'pengy-agent-two', uid: 'two' }, status: { phase: 'Failed' } },
      { metadata: { name: 'pengy-compute-old', uid: 'old' }, status: { phase: 'Failed' } },
      { metadata: { name: 'workspace-running', uid: 'running' }, status: { phase: 'Running' } },
      { metadata: { name: 'workspace-pending', uid: 'pending' }, status: { phase: 'Pending' } },
      { metadata: { name: 'other-pod', uid: 'other' }, status: { phase: 'Failed' } }
    ];
    const api = await fakeApi(0, (call) => (call.method === 'GET' ? { status: 200, body: { items: pods } } : { status: 200, body: {} }));
    const provisioner = new KubernetesProvisioner({ image: 'compute:1', namespace: 'work', baseUrl: `http://127.0.0.1:${api.port}`, token: 't' });

    await provisioner.sweep();
    assert.equal(api.calls[0].path, '/api/v1/namespaces/work/pods?labelSelector=app.kubernetes.io%2Fname%3Dmempengy-compute');
    assert.deepEqual(
      api.calls.slice(1).map((call) => [call.path, call.body]),
      pods
        .slice(0, 3)
        .map((pod) => [
          `/api/v1/namespaces/work/pods/${pod.metadata.name}`,
          { apiVersion: 'v1', kind: 'DeleteOptions', gracePeriodSeconds: 0, preconditions: { uid: pod.metadata.uid } }
        ])
    );
    await api.close();
  });

  it('retries failed deletions on a later sweep without stopping other deletions', async () => {
    const pods = ['one', 'two'].map((name) => ({ metadata: { name: `workspace-${name}`, uid: name }, status: { phase: 'Failed' } }));
    const api = await fakeApi(0, (call) => {
      if (call.method === 'GET') {
        return { status: 200, body: { items: pods } };
      }

      return call.path.endsWith('one') ? { status: 403, body: { message: 'forbidden' } } : { status: 404 };
    });
    const provisioner = new KubernetesProvisioner({ image: 'compute:1', namespace: 'work', baseUrl: `http://127.0.0.1:${api.port}`, token: 't' });

    await assert.rejects(provisioner.sweep(), /Could not delete terminal workspace pods/);
    assert.equal(api.calls.filter((call) => call.method === 'DELETE').length, 2);
    await api.close();
  });
});

describe('a user’s container', () => {
  const agent: ProvisionStart = { ...request, role: 'agent', containerId: 'trial', profile: undefined };
  const environment = [
    'PENGY_CONTAINER_HUB_URL=http://hub:47800',
    'PENGY_JOIN_TOKEN=pgj_secret',
    'PENGY_OUTGOING_PROXY=http://proxy:3128',
    'PENGY_WORKSPACE_ROOT=/workspace'
  ];

  it('is started by Docker with the container command, no privileges, no way to gain any, and limits', async () => {
    const socketPath = join(folder, 'agent.sock');
    const engine = await fakeApi(socketPath, () => ({ status: 201, body: { Id: 'agent1' } }));
    await new DockerProvisioner({ image: 'work:1', socketPath, outgoingProxy: 'http://proxy:3128' }).start(agent);

    const { IPAM: addresses, ...network } = engine.calls[0].body as { IPAM: { Config: { Subnet: string }[] } };
    assert.match(addresses.Config[0].Subnet, /^10\.213\.\d+\.\d+\/28$/);
    assert.deepEqual(network, {
      Name: 'workspace-trial',
      Driver: 'bridge',
      Internal: true,
      EnableIPv6: false,
      Options: { 'com.docker.network.bridge.gateway_mode_ipv4': 'isolated' },
      Labels: { 'mempengy.agent': 'true' }
    });
    assert.deepEqual(
      engine.calls.slice(1, 3).map((call) => (call.body as { Container: string }).Container),
      ['hub', 'proxy']
    );
    const body = engine.calls[3].body as { Cmd: string[]; Env: string[]; Healthcheck: unknown; HostConfig: Record<string, unknown> };
    assert.deepEqual(body.Cmd, AGENT_COMMAND);
    assert.deepEqual(body.Env.sort(), environment);
    assert.deepEqual(body.Healthcheck, { Test: ['NONE'] });
    assert.deepEqual(body.HostConfig, {
      NetworkMode: 'workspace-trial',
      AutoRemove: true,
      Memory: 4096 * 1024 * 1024,
      NanoCpus: 2e9,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges'],
      PidsLimit: 4096,
      Init: true
    });
    await engine.close();
  });

  it('gets a network of 16 addresses that no other has, from the range the operator set, and is refused when none is free', async () => {
    const socketPath = join(folder, 'ranges.sock');
    const taken = new Set<string>();
    const engine = await fakeApi(socketPath, ({ method, path, body }) => {
      if (method === 'POST' && path === '/networks/create') {
        const [{ Subnet: subnet }] = (body as { IPAM: { Config: { Subnet: string }[] } }).IPAM.Config;
        if (taken.has(subnet)) {
          return { status: 403, body: { message: 'invalid pool request: Pool overlaps with other one on this address space' } };
        }

        taken.add(subnet);
      }

      return { status: 201, body: { Id: 'agent1' } };
    });
    const provisioner = new DockerProvisioner({ image: 'work:1', socketPath, networkRange: '10.9.8.0/26' });
    for (const containerId of ['one', 'two', 'three', 'four']) {
      await provisioner.start({ ...agent, containerId });
    }

    assert.deepEqual([...taken].sort(), ['10.9.8.0/28', '10.9.8.16/28', '10.9.8.32/28', '10.9.8.48/28']);
    await assert.rejects(
      provisioner.start({ ...agent, containerId: 'five' }),
      /All 4 networks of 10\.9\.8\.0\/26 are in use\. Set a larger compute\.networkRange/
    );
    await engine.close();
  });

  it('does not start with a range that is none', () => {
    for (const networkRange of ['10.9.8.0', '10.9.8.0/29', '10.0.0.0/7', '10.9.8.1/24', '10.9.8.256/24', 'fd00::/8', '10.9.8.0/24/1']) {
      assert.throws(() => new DockerProvisioner({ image: 'work:1', networkRange }), /is not a range|does not begin/, networkRange);
    }
  });

  it('is started by Kubernetes as an ordinary user with no privileges and limits', async () => {
    const api = await fakeApi(0, () => ({ status: 201, body: {} }));
    const provisioner = new KubernetesProvisioner({
      image: 'work:1',
      namespace: 'work',
      baseUrl: `http://127.0.0.1:${api.port}`,
      token: 't',
      outgoingProxy: 'http://proxy:3128'
    });
    await provisioner.start(agent);

    const pod = api.calls.find((call) => call.method === 'POST')!.body as {
      spec: {
        securityContext: { runAsUser: number; runAsNonRoot: boolean };
        automountServiceAccountToken: boolean;
        containers: { command: string[]; env: { name: string; value: string }[]; securityContext: unknown; resources: { limits: unknown } }[];
      };
    };
    const [container] = pod.spec.containers;
    assert.deepEqual(container.command, AGENT_COMMAND);
    assert.deepEqual(container.env.map(({ name, value }) => `${name}=${value}`).sort(), environment);
    assert.equal(pod.spec.securityContext.runAsUser, 1001);
    assert.equal(pod.spec.securityContext.runAsNonRoot, true);
    assert.equal(pod.spec.automountServiceAccountToken, false);
    assert.deepEqual(container.securityContext, { allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] } });
    assert.deepEqual(container.resources.limits, { memory: '4096Mi', cpu: '2' });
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

describe('what goes wrong with a provisioner is said plainly', () => {
  it("Docker: a refused create names the engine's reason, and an engine that is not there says so", async () => {
    const socketPath = join(folder, 'refuse-create.sock');
    const engine = await fakeApi(socketPath, (call) =>
      call.path.startsWith('/containers/create') ? { status: 404, body: { message: 'No such image: compute:missing' } } : { status: 201, body: {} }
    );
    await assert.rejects(new DockerProvisioner({ image: 'compute:missing', socketPath }).start(request), /No such image: compute:missing/);
    assert.ok(engine.calls.some((call) => call.path === '/containers/create?name=workspace-trial'));
    assert.ok(!engine.calls.some((call) => call.path.endsWith('/start')), 'a refused container is not started');
    assert.ok(
      engine.calls.some((call) => call.method === 'DELETE' && call.path === '/networks/workspace-trial'),
      'its network is cleaned up'
    );
    await engine.close();

    await assert.rejects(new DockerProvisioner({ image: 'compute:1', socketPath: join(folder, 'nobody-listens.sock') }).start(request), /ENOENT|ECONNREFUSED/);
  });

  it('Docker: an answer that is not JSON, and a created container with no id, are failures, not a quiet success', async () => {
    const plain = await fakeApi(join(folder, 'plain.sock'), () => ({ status: 502 }));
    await assert.rejects(new DockerProvisioner({ image: 'c', socketPath: join(folder, 'plain.sock') }).start(request), /status 502/);
    await plain.close();

    const noId = await fakeApi(join(folder, 'no-id.sock'), () => ({ status: 201, body: {} }));
    await assert.rejects(new DockerProvisioner({ image: 'c', socketPath: join(folder, 'no-id.sock') }).start(request), /did not say which container/);
    await noId.close();
  });

  it('Docker: releasing what is already gone is not a warning, and an http address (a socket proxy) works as the socket does', async () => {
    const api = await fakeApi(0, (call) =>
      call.method === 'DELETE' || (call.method === 'GET' && call.path.startsWith('/networks/'))
        ? { status: 404, body: { message: 'Not found' } }
        : { status: 201, body: { Id: 'abc' } }
    );
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (message: string) => void warnings.push(message);
    try {
      const provisioner = new DockerProvisioner({ image: 'c', baseUrl: `http://127.0.0.1:${api.port}` });
      await provisioner.start(request);
      await provisioner.release('trial');
    } finally {
      console.warn = original;
    }

    assert.deepEqual(warnings, []);
    assert.equal(api.calls.at(-2)?.path, '/containers/workspace-trial?force=true');
    assert.equal(api.calls.at(-1)?.path, '/networks/workspace-trial');
    await api.close();
  });

  it('Docker: a profile that is not defined falls back to the default agent limits', async () => {
    const engine = await fakeApi(join(folder, 'no-profile.sock'), () => ({ status: 201, body: { Id: 'x1' } }));
    await new DockerProvisioner({ image: 'c', socketPath: join(folder, 'no-profile.sock'), profiles: [{ id: 'large', label: 'L', memoryMb: 1024 }] }).start({
      ...request,
      profile: 'nope'
    });
    const hostConfig = (engine.calls.find((call) => call.path.startsWith('/containers/create'))!.body as { HostConfig: { Memory: number; NanoCpus: number } })
      .HostConfig;
    assert.equal(hostConfig.Memory, 4096 * 1024 * 1024);
    assert.equal(hostConfig.NanoCpus, 2e9);
    await engine.close();
  });

  it('Kubernetes: pod names are stable per user and releasing a gone pod is quiet', async () => {
    const api = await fakeApi(0, (call) => (call.method === 'DELETE' ? { status: 404, body: { message: 'not found' } } : { status: 201, body: {} }));
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (message: string) => void warnings.push(message);
    try {
      const provisioner = new KubernetesProvisioner({ image: 'c', namespace: 'work', baseUrl: `http://127.0.0.1:${api.port}`, token: 't' });
      await provisioner.start({ ...request, containerId: 'one' });
      await provisioner.start({ ...request, containerId: 'two' });
      const names = api.calls
        .filter((call) => call.path.endsWith('/pods') && call.method === 'POST')
        .map((call) => (call.body as { metadata: { name: string } }).metadata.name);
      assert.deepEqual(names, [workspaceName(request.ownerId), workspaceName(request.ownerId)]);

      await provisioner.release('one');
      await provisioner.release('two');
    } finally {
      console.warn = original;
      await api.close();
    }

    assert.deepEqual(warnings, []);
    assert.equal(api.calls.filter((call) => call.method === 'DELETE').length, 4);
  });

  it("Kubernetes: the owner's id is in no field of the pod, and the join token only in its environment", async () => {
    const api = await fakeApi(0, () => ({ status: 201, body: {} }));
    await new KubernetesProvisioner({ image: 'c', namespace: 'work', baseUrl: `http://127.0.0.1:${api.port}`, token: 't' }).start(request);
    const pod = JSON.stringify(api.calls.find((call) => call.path.endsWith('/pods'))?.body);

    assert.doesNotMatch(pod, /alice|example\.com/);
    assert.equal(pod.split('pgj_secret').length - 1, 1, 'the token is there once, in the environment');
    await api.close();
  });

  it('Kubernetes in a cluster: an empty namespace is not a namespace, and an address that is given needs no cluster', () => {
    const serviceAccountDir = mkdtempSync(join(folder, 'account-'));
    writeFileSync(join(serviceAccountDir, 'namespace'), 'pengy');
    writeFileSync(join(serviceAccountDir, 'token'), 'pod-token');
    writeFileSync(join(serviceAccountDir, 'ca.crt'), 'certificate');

    assert.equal(
      inClusterOptions({ image: 'c', namespace: '' }, { serviceAccountDir, environment: { KUBERNETES_SERVICE_HOST: '10.0.0.1' } }).namespace,
      'pengy'
    );
    assert.equal(
      inClusterOptions({ image: 'c', baseUrl: 'https://api.example:6443' }, { serviceAccountDir, environment: {} }).baseUrl,
      'https://api.example:6443'
    );
  });
});

describe('a started computer’s files are scratch space', () => {
  const podOf = (calls: Recorded[]) =>
    calls.find((call) => call.path.endsWith('/pods'))?.body as {
      spec: {
        securityContext: Record<string, number>;
        volumes: { name: string; emptyDir?: object }[];
        containers: { volumeMounts: { name: string; mountPath: string }[] }[];
      };
    };

  it('Kubernetes: projects are on an emptyDir at the root, no claim is made, and the pod runs as the image’s user', async () => {
    const api = await fakeApi(0, () => ({ status: 201, body: {} }));
    try {
      await new KubernetesProvisioner({ image: 'c', namespace: 'work', baseUrl: `http://127.0.0.1:${api.port}`, token: 't' }).start({
        ...request,
        workspaceRoot: '/projects'
      });
      assert.equal(api.calls.length, 2, 'the pod lookup and creation do not ask the cluster for storage');
      assert.equal(api.calls.find((call) => call.method === 'POST')?.path, '/api/v1/namespaces/work/pods');
      const pod = podOf(api.calls);
      assert.deepEqual(
        pod.spec.volumes.find((volume) => volume.name === 'workspace'),
        { name: 'workspace', emptyDir: {} }
      );
      assert.deepEqual(
        pod.spec.containers[0].volumeMounts.find((mount) => mount.name === 'workspace'),
        { name: 'workspace', mountPath: '/projects' }
      );
      assert.deepEqual(pod.spec.securityContext, {
        runAsUser: 1001,
        runAsGroup: 1001,
        fsGroup: 1001,
        runAsNonRoot: true,
        seccompProfile: { type: 'RuntimeDefault' }
      });
      assert.doesNotMatch(JSON.stringify(api.calls), /persistentVolumeClaim/);
    } finally {
      await api.close();
    }
  });

  it('Docker: no volume is named or mounted, and the files go when the container does', async () => {
    const engine = await fakeApi(join(folder, 'volumes.sock'), () => ({ status: 201, body: { Id: 'v1' } }));
    try {
      await new DockerProvisioner({ image: 'c', socketPath: join(folder, 'volumes.sock') }).start({ ...request, workspaceRoot: '/projects' });
      const created = engine.calls.find((call) => call.path.startsWith('/containers/create'))!.body as { HostConfig?: Record<string, unknown>; Env?: string[] };
      assert.equal(created.HostConfig?.['Binds'], undefined);
      assert.equal(created.HostConfig?.['Mounts'], undefined);
      assert.ok(created.Env?.includes('PENGY_WORKSPACE_ROOT=/projects'));
      assert.ok(created.HostConfig?.['AutoRemove']);
    } finally {
      await engine.close();
    }
  });

  it('a started container is told where its projects are, and nothing else changes', () => {
    assert.equal(computeEnvironment({ hubUrl: 'h', joinToken: 't' }).PENGY_WORKSPACE_ROOT, '/workspace');
    const environment = computeEnvironment({ hubUrl: 'h', joinToken: 't', workspaceRoot: '/p', outgoingProxy: 'http://proxy:3128', username: 'alice' });
    assert.equal(environment.PENGY_WORKSPACE_ROOT, '/p');
    assert.equal(environment.PENGY_OUTGOING_PROXY, 'http://proxy:3128');
    assert.equal(environment.PENGY_USERNAME, 'alice');
  });
});
