import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { DockerProvisioner } from '@mempengy/core/provisioning/docker-provisioner';
import { inClusterOptions, KubernetesProvisioner } from '@mempengy/core/provisioning/kubernetes-provisioner';
import { computeEnvironment } from '@mempengy/core/provisioning/compute-profiles';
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
    assert.deepEqual(body.Env.sort(), [
      'PENGY_HUB_URL=http://hub:47800',
      'PENGY_JOIN_TOKEN=pgj_secret',
      'PENGY_ROLES=compute',
      'PENGY_WORKSPACE_ROOT=/workspace'
    ]);
    assert.equal(body.Labels.team, 'research');
    assert.doesNotMatch(JSON.stringify(body.Labels), /alice/);
    assert.match(
      (body.HostConfig.Binds as string[])[0],
      /^pengy-work-[0-9a-f]{12}-files:\/workspace$/,
      'the projects are on a volume that outlives the container'
    );
    assert.doesNotMatch(JSON.stringify(body.HostConfig), /alice/);
    assert.deepEqual(
      { ...body.HostConfig, Binds: undefined },
      { AutoRemove: true, NetworkMode: 'pengy', Memory: 2048 * 1024 * 1024, NanoCpus: 1.5e9, Binds: undefined }
    );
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

    const [volume, create] = api.calls;
    assert.equal(volume.path, '/api/v1/namespaces/work/persistentvolumeclaims');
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
    assert.deepEqual(pod.spec.containers[0].env.map(({ name }) => name).sort(), ['PENGY_HUB_URL', 'PENGY_JOIN_TOKEN', 'PENGY_ROLES', 'PENGY_WORKSPACE_ROOT']);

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

describe('what goes wrong with a provisioner is said plainly', () => {
  it("Docker: a refused create names the engine's reason, and an engine that is not there says so", async () => {
    const socketPath = join(folder, 'refuse-create.sock');
    const engine = await fakeApi(socketPath, () => ({ status: 404, body: { message: 'No such image: compute:missing' } }));
    await assert.rejects(new DockerProvisioner({ image: 'compute:missing', socketPath }).start(request), /No such image: compute:missing/);
    assert.equal(engine.calls.length, 1, 'nothing was started or removed after a refused create');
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

  it('Docker: stopping what is already gone is not a warning, and an http address (a socket proxy) works as the socket does', async () => {
    const api = await fakeApi(0, (call) =>
      call.path.includes('/stop') ? { status: 404, body: { message: 'No such container' } } : { status: 201, body: { Id: 'abc' } }
    );
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (message: string) => void warnings.push(message);
    try {
      const provisioner = new DockerProvisioner({ image: 'c', baseUrl: `http://127.0.0.1:${api.port}` });
      await provisioner.start(request);
      provisioner.stopAll();
      await sleep(100);
    } finally {
      console.warn = original;
    }

    assert.deepEqual(warnings, []);
    assert.equal(api.calls.at(-1)?.path, '/containers/abc/stop?t=5');
    await api.close();
  });

  it('Docker: a profile that is not defined gives the container no limits', async () => {
    const engine = await fakeApi(join(folder, 'no-profile.sock'), () => ({ status: 201, body: { Id: 'x1' } }));
    await new DockerProvisioner({ image: 'c', socketPath: join(folder, 'no-profile.sock'), profiles: [{ id: 'large', label: 'L', memoryMb: 1024 }] }).start({
      ...request,
      profile: 'nope'
    });
    assert.deepEqual((engine.calls[0].body as { HostConfig: { Binds: unknown[] } }).HostConfig.Binds.length, 1);
    assert.equal(
      Object.keys((engine.calls[0].body as { HostConfig: object }).HostConfig)
        .sort()
        .join(),
      'AutoRemove,Binds',
      'no memory or cpu limits'
    );
    await engine.close();
  });

  it('Kubernetes: two starts make two differently named pods, and a pod that is already gone is not a warning', async () => {
    const api = await fakeApi(0, (call) => (call.method === 'DELETE' ? { status: 404, body: { message: 'not found' } } : { status: 201, body: {} }));
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (message: string) => void warnings.push(message);
    try {
      const provisioner = new KubernetesProvisioner({ image: 'c', namespace: 'work', baseUrl: `http://127.0.0.1:${api.port}`, token: 't' });
      await provisioner.start(request);
      await provisioner.start(request);
      const names = api.calls
        .filter((call) => call.path.endsWith('/pods') && call.method === 'POST')
        .map((call) => (call.body as { metadata: { name: string } }).metadata.name);
      assert.notEqual(names[0], names[1]);
      assert.equal(names[0].slice(0, 27), names[1].slice(0, 27), 'the same owner and workspace share the prefix, so they can be found together');

      provisioner.stopAll();
      await sleep(100);
    } finally {
      console.warn = original;
      await api.close();
    }

    assert.deepEqual(warnings, []);
    assert.equal(api.calls.filter((call) => call.method === 'DELETE').length, 2);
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

describe('the volume that keeps a person’s projects', () => {
  const podOf = (calls: Recorded[]) =>
    calls.find((call) => call.path.endsWith('/pods'))?.body as {
      spec: {
        securityContext: Record<string, number>;
        volumes: { name: string; emptyDir?: object; persistentVolumeClaim?: { claimName: string } }[];
        containers: { volumeMounts: { name: string; mountPath: string }[] }[];
      };
    };

  it('Kubernetes: makes one claim for the person, mounts it where projects live, and runs the pod as the image’s user', async () => {
    const api = await fakeApi(0, () => ({ status: 201, body: {} }));
    const provisioner = new KubernetesProvisioner({
      image: 'c',
      namespace: 'work',
      baseUrl: `http://127.0.0.1:${api.port}`,
      token: 't',
      volumeSize: '20Gi',
      storageClass: 'fast'
    });
    try {
      await provisioner.start({ ...request, workspaceRoot: '/projects' });
      const claim = api.calls[0].body as { metadata: { name: string; labels: Record<string, string> }; spec: Record<string, unknown> };
      assert.equal(api.calls[0].path, '/api/v1/namespaces/work/persistentvolumeclaims');
      assert.match(claim.metadata.name, /^pengy-work-[0-9a-f]{12}-files$/);
      assert.doesNotMatch(JSON.stringify(claim), /alice/);
      assert.deepEqual(claim.spec, { accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '20Gi' } }, storageClassName: 'fast' });

      const pod = podOf(api.calls);
      assert.deepEqual(
        pod.spec.volumes.find((volume) => volume.name === 'workspace'),
        { name: 'workspace', persistentVolumeClaim: { claimName: claim.metadata.name } }
      );
      assert.deepEqual(
        pod.spec.containers[0].volumeMounts.find((mount) => mount.name === 'workspace'),
        { name: 'workspace', mountPath: '/projects' }
      );
      assert.deepEqual(pod.spec.securityContext, { runAsUser: 10001, runAsGroup: 10001, fsGroup: 10001 });
    } finally {
      await api.close();
    }
  });

  it('Kubernetes: the same person gets the same claim every start, and a claim that exists is not an error', async () => {
    const api = await fakeApi(0, (call) =>
      call.path.endsWith('/persistentvolumeclaims') ? { status: 409, body: { message: 'already exists' } } : { status: 201, body: {} }
    );
    const provisioner = new KubernetesProvisioner({ image: 'c', namespace: 'work', baseUrl: `http://127.0.0.1:${api.port}`, token: 't' });
    try {
      await provisioner.start(request);
      await provisioner.start(request);
      const claims = api.calls
        .filter((call) => call.path.endsWith('/persistentvolumeclaims'))
        .map((call) => (call.body as { metadata: { name: string } }).metadata.name);
      assert.equal(claims.length, 2);
      assert.equal(claims[0], claims[1]);
      assert.equal(api.calls.filter((call) => call.path.endsWith('/pods')).length, 2, 'both starts went on to make their pod');
    } finally {
      await api.close();
    }
  });

  it('Kubernetes: a claim the cluster refuses stops the start before any pod is made', async () => {
    const api = await fakeApi(0, () => ({ status: 403, body: { message: 'persistentvolumeclaims is forbidden' } }));
    try {
      await assert.rejects(
        new KubernetesProvisioner({ image: 'c', namespace: 'work', baseUrl: `http://127.0.0.1:${api.port}`, token: 't' }).start(request),
        /persistentvolumeclaims is forbidden/
      );
      assert.equal(api.calls.length, 1);
    } finally {
      await api.close();
    }
  });

  it('Kubernetes: with persistence off there is no claim and the projects go with the pod', async () => {
    const api = await fakeApi(0, () => ({ status: 201, body: {} }));
    try {
      await new KubernetesProvisioner({ image: 'c', namespace: 'work', baseUrl: `http://127.0.0.1:${api.port}`, token: 't', persistWorkspace: false }).start(
        request
      );
      assert.equal(api.calls.length, 1);
      assert.deepEqual(
        podOf(api.calls).spec.volumes.find((volume) => volume.name === 'workspace'),
        { name: 'workspace', emptyDir: {} }
      );
    } finally {
      await api.close();
    }
  });

  it('Docker: the volume is named for the person and mounted where projects live; with persistence off there is none', async () => {
    const engine = await fakeApi(join(folder, 'volumes.sock'), () => ({ status: 201, body: { Id: 'v1' } }));
    try {
      await new DockerProvisioner({ image: 'c', socketPath: join(folder, 'volumes.sock') }).start({ ...request, workspaceRoot: '/projects' });
      await new DockerProvisioner({ image: 'c', socketPath: join(folder, 'volumes.sock'), persistWorkspace: false }).start(request);
      const [first, , second] = engine.calls.map((call) => call.body as { HostConfig?: { Binds?: string[] }; Env?: string[] });
      assert.match(first.HostConfig?.Binds?.[0] ?? '', /^pengy-work-[0-9a-f]{12}-files:\/projects$/);
      assert.ok(first.Env?.includes('PENGY_WORKSPACE_ROOT=/projects'));
      assert.equal(second.HostConfig?.Binds, undefined);
    } finally {
      await engine.close();
    }
  });

  it('a started computer is told where its projects are and when to stop, and nothing else changes', () => {
    assert.equal(computeEnvironment({ hubUrl: 'h', joinToken: 't' }).PENGY_WORKSPACE_ROOT, '/workspace');
    assert.equal(computeEnvironment({ hubUrl: 'h', joinToken: 't' }).PENGY_IDLE_EXIT_MINUTES, undefined);
    const environment = computeEnvironment({ hubUrl: 'h', joinToken: 't', workspaceRoot: '/p', idleExitMinutes: 15 });
    assert.equal(environment.PENGY_WORKSPACE_ROOT, '/p');
    assert.equal(environment.PENGY_IDLE_EXIT_MINUTES, '15');
  });
});
