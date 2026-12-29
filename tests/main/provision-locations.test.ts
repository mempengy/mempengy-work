import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { DockerProvisioner } from '@mempengy/core/provisioning/docker-provisioner';
import { KubernetesProvisioner } from '@mempengy/core/provisioning/kubernetes-provisioner';
import { PersonIdentities } from '@mempengy/core/provisioning/identities';
import type { LocationConfig, PersonIdentity } from '@mempengy/core/provisioning/locations';
import { ComputeProvisioning } from '@mempengy/core/provisioning/service';
import type { ComputeProvisioner, ProvisionStart } from '@mempengy/core/provisioning/types';
import { ProcessProvisioner } from '@mempengy/core/provisioning/process-provisioner';
import { RuntimeRegistry } from '@mempengy/core/workspace/remote';

interface Call {
  method: string;
  path: string;
  body: Record<string, unknown>;
}

/** An API that records each call and says yes. */
async function fakeApi(listenOn: string | number) {
  const calls: Call[] = [];
  const server: Server = createServer(async (incoming, outgoing) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) {
      chunks.push(chunk as Buffer);
    }

    const text = Buffer.concat(chunks).toString('utf8');
    calls.push({ method: incoming.method ?? '', path: incoming.url ?? '', body: text ? JSON.parse(text) : {} });
    outgoing.writeHead(201, { 'Content-Type': 'application/json' });
    outgoing.end(JSON.stringify({ Id: 'container-1' }));
  });
  server.unref();
  await new Promise<void>((resolve) => (typeof listenOn === 'string' ? server.listen(listenOn, resolve) : server.listen(listenOn, '127.0.0.1', resolve)));

  return {
    calls,
    port: typeof listenOn === 'number' ? (server.address() as { port: number }).port : 0,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

const folder = mkdtempSync(join(tmpdir(), 'locations-'));
after(() => rmSync(folder, { recursive: true, force: true }));

const ada: PersonIdentity = { groups: ['lab-members'], attributes: { username: 'ada', uid: 20001, gid: 20000 } };
const home = { id: 'home', name: 'Home', path: '/homes/ada', access: 'read-write' as const };
const datasets = { id: 'datasets', name: 'Datasets', path: '/mnt/datasets', access: 'read-only' as const };

const start = (more: Partial<ProvisionStart> = {}): ProvisionStart => ({
  ownerId: 'ldap:ada',
  workspaceId: 'w1',
  label: 'Started',
  hubUrl: 'http://hub:47800',
  joinToken: 'pgj_secret',
  workspaceRoot: '/workspace',
  identity: ada,
  locations: [home, datasets],
  ...more
});

const backing = {
  home: { nfs: { server: 'nfs.example.org', path: '/export/homes' }, subPath: '{identity.username}' },
  datasets: { nfs: { server: 'nfs.example.org', path: '/export/datasets' } }
};

const podOf = (calls: Call[]) =>
  calls.find((call) => call.path.endsWith('/pods'))!.body as {
    spec: {
      securityContext: Record<string, unknown>;
      containers: { env: { name: string; value: string }[]; volumeMounts: Record<string, unknown>[] }[];
      volumes: Record<string, unknown>[];
    };
  };

describe('a pod that mounts the person’s home and runs as them', () => {
  const options = (port: number) => ({ image: 'compute:1', namespace: 'work', baseUrl: `http://127.0.0.1:${port}`, token: 't', backing, homeLocation: 'home' });

  it('mounts each location from its source, read-only where it is, and runs as their ids with no fsGroup', async () => {
    const api = await fakeApi(0);
    await new KubernetesProvisioner(options(api.port)).start(start({ workspaceRoot: '/homes/ada/pengy' }));

    assert.equal(
      api.calls.some((call) => call.path.includes('persistentvolumeclaims')),
      false,
      'projects are inside the home, which needs no claim of its own'
    );
    const pod = podOf(api.calls);
    assert.deepEqual(pod.spec.securityContext, { runAsUser: 20001, runAsGroup: 20000, runAsNonRoot: true });
    assert.deepEqual(pod.spec.volumes, [
      { name: 'data', emptyDir: {} },
      { name: 'location-0', nfs: { server: 'nfs.example.org', path: '/export/homes/ada' } },
      { name: 'location-1', nfs: { server: 'nfs.example.org', path: '/export/datasets', readOnly: true } }
    ]);
    assert.deepEqual(pod.spec.containers[0].volumeMounts, [
      { name: 'data', mountPath: '/data' },
      { name: 'location-0', mountPath: '/homes/ada' },
      { name: 'location-1', mountPath: '/mnt/datasets', readOnly: true }
    ]);
    const environment = Object.fromEntries(pod.spec.containers[0].env.map(({ name, value }) => [name, value]));
    assert.equal(environment['HOME'], '/homes/ada');
    assert.equal(environment['PENGY_WORKSPACE_ROOT'], '/homes/ada/pengy');
    assert.doesNotMatch(JSON.stringify(api.calls), /ldap:ada/, 'the owner id is not in anything the cluster sees');
    await api.close();
  });

  it('keeps projects on their own backing when the root is outside every location, and says where HOME is without a home location', async () => {
    const api = await fakeApi(0);
    const projects = { workspace: { pvc: 'pengy-workspaces', subPath: '{identity.username}/{workspaceId}' } };
    await new KubernetesProvisioner({ ...options(api.port), backing: { ...backing, ...projects }, homeLocation: undefined }).start(start());

    const pod = podOf(api.calls);
    assert.deepEqual(pod.spec.volumes.at(-1), { name: 'workspace', persistentVolumeClaim: { claimName: 'pengy-workspaces' } });
    assert.deepEqual(pod.spec.containers[0].volumeMounts.at(-1), { name: 'workspace', mountPath: '/workspace', subPath: 'ada/w1' });
    assert.equal(pod.spec.containers[0].env.find(({ name }) => name === 'HOME')?.value, '/data', 'a writable place that is not shared');
    assert.equal(
      api.calls.some((call) => call.path.includes('persistentvolumeclaims')),
      false
    );
    await api.close();
  });

  it('puts projects on scratch space when nothing else holds them, with no claim and no group on the volume', async () => {
    const api = await fakeApi(0);
    await new KubernetesProvisioner({ ...options(api.port), backing: { datasets: backing.datasets } }).start(start({ locations: [datasets] }));

    assert.equal(api.calls.length, 1, 'only the pod');
    const pod = podOf(api.calls);
    assert.deepEqual(pod.spec.securityContext, { runAsUser: 20001, runAsGroup: 20000, runAsNonRoot: true });
    assert.deepEqual(pod.spec.volumes.at(-1), { name: 'workspace', emptyDir: {} });
    await api.close();
  });

  it('runs as the image’s own user when the sign-in has no ids, and mounts nothing for a person who sees no location', async () => {
    const api = await fakeApi(0);
    await new KubernetesProvisioner(options(api.port)).start(start({ identity: { groups: [], attributes: { username: 'ada' } }, locations: [] }));

    const pod = podOf(api.calls);
    assert.deepEqual(pod.spec.securityContext, { runAsUser: 1001, runAsGroup: 1001, fsGroup: 1001, runAsNonRoot: true });
    assert.equal(
      pod.spec.containers[0].env.some(({ name }) => name === 'HOME'),
      false
    );
    await api.close();
  });

  it('refuses before creating anything when the ids are unsafe or the backing is missing', async () => {
    const api = await fakeApi(0);
    const provisioner = new KubernetesProvisioner(options(api.port));
    for (const attributes of [{ uid: 0, gid: 0 }, { uid: 20001 }, { uid: 500, gid: 500 }] as Record<string, number>[]) {
      await assert.rejects(
        provisioner.start(start({ identity: { groups: [], attributes: { username: 'ada', ...attributes } } })),
        (error) => (error as { code?: string }).code === 'invalid_identity'
      );
    }

    await assert.rejects(provisioner.start(start({ locations: [{ ...datasets, id: 'unlisted' }] })), /no backing configured/);
    await assert.rejects(provisioner.start(start({ identity: { groups: [], attributes: { uid: 20001, gid: 20000 } } })), /no username/);
    assert.equal(api.calls.length, 0, 'no claim and no pod');
    await api.close();
  });

  it('says what it serves: per person, per kind', () => {
    const provisioner = new KubernetesProvisioner({ ...options(1), backing: { ...backing, odd: { hostPath: '/srv' } } });
    const location = (id: string, more: Partial<LocationConfig> = {}): LocationConfig => ({
      id,
      name: id,
      path: `/${id}`,
      access: 'read-only',
      visibleTo: [],
      delivery: ['mount'],
      ...more
    });
    assert.equal(provisioner.serves(location('home')).scoped, true);
    assert.equal(provisioner.serves(location('datasets')).scoped, false);
    assert.equal(provisioner.serves(location('odd')).mount, true);
    assert.equal(provisioner.serves(location('missing')).mount, false);
  });
});

describe('a container that mounts the person’s home and runs as them', () => {
  it('attaches an NFS export through the engine and a host directory as a bind, and runs as their ids', async () => {
    const socketPath = join(folder, 'docker.sock');
    const engine = await fakeApi(socketPath);
    const provisioner = new DockerProvisioner({
      image: 'compute:1',
      socketPath,
      backing: { ...backing, datasets: { hostPath: '/srv/datasets' } },
      homeLocation: 'home'
    });
    await provisioner.start(start({ workspaceRoot: '/homes/ada/pengy' }));

    const created = engine.calls[0]!.body as { User: string; Env: string[]; HostConfig: Record<string, unknown> };
    assert.equal(created.User, '20001:20000');
    assert.ok(created.Env.includes('HOME=/homes/ada'));
    assert.equal(created.HostConfig.Binds, undefined, 'no generated volume: projects are in the home');
    assert.deepEqual(created.HostConfig.Mounts, [
      {
        Type: 'volume',
        Target: '/homes/ada',
        ReadOnly: false,
        VolumeOptions: { NoCopy: true, DriverConfig: { Name: 'local', Options: { type: 'nfs', o: 'addr=nfs.example.org,rw', device: ':/export/homes/ada' } } }
      },
      { Type: 'bind', Source: '/srv/datasets', Target: '/mnt/datasets', ReadOnly: true }
    ]);
    provisioner.stopAll();
    await engine.close();
  });

  it('cannot attach a volume claim, and gives a person running as themselves scratch space they own', async () => {
    const socketPath = join(folder, 'refusing.sock');
    const engine = await fakeApi(socketPath);
    const provisioner = new DockerProvisioner({ image: 'compute:1', socketPath, backing: { home: { pvc: 'homes' } } });
    await assert.rejects(provisioner.start(start()), /cannot attach a volume claim/);
    assert.equal(engine.calls.length, 0);
    assert.equal(provisioner.serves({ id: 'home', name: 'h', path: '/h', access: 'read-write', visibleTo: [], delivery: ['mount'] }).mount, false);

    const temporary = new DockerProvisioner({ image: 'compute:1', socketPath });
    await temporary.start(start({ locations: [] }));
    assert.deepEqual((engine.calls[0]!.body as { HostConfig: Record<string, unknown> }).HostConfig['Tmpfs'], { '/workspace': 'uid=20001,gid=20000,mode=0755' });
    temporary.stopAll();
    await engine.close();
  });
});

describe('the server giving a person their locations', () => {
  const place = (id: string, more: Partial<LocationConfig> = {}): LocationConfig => ({
    id,
    name: id,
    path: `/mnt/${id}`,
    access: 'read-only',
    visibleTo: [],
    delivery: ['mount'],
    ...more
  });
  const recording = (served: ComputeProvisioner['serves']): ComputeProvisioner & { starts: ProvisionStart[] } => {
    const starts: ProvisionStart[] = [];

    return { id: 'recording', starts, profiles: () => [], start: async (request) => void starts.push(request), stopAll: () => undefined, serves: served };
  };

  const everything = () => ({ mount: true, stage: false, scoped: true, enforcesReadOnly: true });

  it('refuses at start-up a location the provisioner cannot deliver, cannot isolate, or cannot keep read-only', () => {
    const provisioning = new ComputeProvisioning(new RuntimeRegistry());
    const known = new Set(['username']);
    const use = (provisioner: ComputeProvisioner, locations: LocationConfig[], root?: string) =>
      provisioning.use(provisioner, 'http://hub', root ? { workspaceRoot: root } : {}, { locations, knownAttributes: known });
    assert.throws(
      () => use(recording(undefined), [place('datasets')]),
      /Location datasets cannot be delivered: the recording provisioner has nothing to back it with/
    );
    assert.throws(
      () =>
        use(
          recording(() => ({ ...everything(), mount: false, reason: 'no source named' })),
          [place('datasets')]
        ),
      /no source named/
    );
    assert.throws(
      () =>
        use(
          recording(() => ({ ...everything(), scoped: false })),
          [place('home', { isolation: 'scoped' })]
        ),
      /needs isolation/
    );
    assert.throws(
      () =>
        use(
          recording(() => ({ ...everything(), enforcesReadOnly: false })),
          [place('datasets')]
        ),
      /cannot enforce/
    );
    assert.throws(() => use(recording(everything), [place('a', { path: '/mnt' }), place('b', { path: '/mnt/b' })]), /overlap/);
    assert.throws(() => use(recording(everything), [], '/homes/{identity.nobody}/pengy'), /no authenticator has an attribute/);
    assert.throws(() => use(new ProcessProvisioner({ command: ['x'], dataRoot: folder }), [place('datasets')]), /nothing to back it with/);
    assert.doesNotThrow(() =>
      use(
        recording(everything),
        [place('datasets'), place('home', { path: '/homes/{identity.username}', isolation: 'scoped' })],
        '/homes/{identity.username}/pengy'
      )
    );
  });

  it('starts the computer with this person’s root and locations, from what the sign-in said and nothing the caller sends', async () => {
    const provisioning = new ComputeProvisioning(new RuntimeRegistry(), { readyTimeoutMs: 50 });
    provisioning.identities = new PersonIdentities();
    provisioning.identities.note('ldap:ada', ada);
    const provisioner = recording(everything);
    provisioning.use(
      provisioner,
      'http://hub',
      { workspaceRoot: '/homes/{identity.username}/pengy' },
      {
        locations: [
          place('home', { path: '/homes/{identity.username}', access: 'read-write' }),
          place('datasets', { visibleTo: ['group:lab-members'] }),
          place('staff', { visibleTo: ['group:staff'] })
        ],
        knownAttributes: new Set(['username'])
      }
    );
    assert.equal(provisioning.workspaceRootFor('ldap:ada'), '/homes/ada/pengy');
    assert.equal(provisioning.workspaceRootFor('ldap:unknown'), undefined, 'a root that names the person is not guessed for a stranger');

    await provisioning.provision({ ownerId: 'ldap:ada', workspaceId: 'w1', startedBy: 'model' });
    const [started] = provisioner.starts;
    assert.equal(started?.workspaceRoot, '/homes/ada/pengy');
    assert.deepEqual(started?.identity, ada);
    assert.deepEqual(
      started?.locations?.map(({ id, path }) => [id, path]),
      [
        ['home', '/homes/ada'],
        ['datasets', '/mnt/datasets']
      ],
      'staff is not theirs to see'
    );
  });

  it('says plainly when the sign-in gave no value the root or a location needs, and starts nothing', async () => {
    const provisioning = new ComputeProvisioning(new RuntimeRegistry());
    provisioning.identities = new PersonIdentities();
    const provisioner = recording(everything);
    provisioning.use(provisioner, 'http://hub', { workspaceRoot: '/homes/{identity.username}' }, { locations: [], knownAttributes: new Set(['username']) });
    const result = await provisioning.provision({ ownerId: 'ldap:ada', workspaceId: 'w1', startedBy: 'harness' });
    assert.equal(result.status, 'failed');
    assert.equal(result.status === 'failed' && result.code, 'invalid_identity');
    assert.match(result.status === 'failed' ? result.message : '', /no username/);
    assert.equal(provisioner.starts.length, 0);
  });

  it('passes on a refusal from the provisioner as what it is, not as a crash', async () => {
    const provisioning = new ComputeProvisioning(new RuntimeRegistry());
    const { ProvisionRefused } = await import('@mempengy/core/provisioning/types');
    provisioning.use(
      {
        id: 'refusing',
        profiles: () => [],
        start: async () => Promise.reject(new ProvisionRefused('invalid_identity', 'Your account has no group id.')),
        stopAll: () => undefined
      },
      'http://hub'
    );
    const result = await provisioning.provision({ ownerId: 'x', workspaceId: '', startedBy: 'model' });
    assert.deepEqual(result, { status: 'failed', code: 'invalid_identity', message: 'Your account has no group id.' });
  });

  it('knows whether a person’s projects survive their computer: only on storage the administrator named', () => {
    const keeps = (places: { locations?: LocationConfig[]; keepsWorkspace?: boolean }, root?: string, groups: string[] = []) => {
      const provisioning = new ComputeProvisioning(new RuntimeRegistry());
      provisioning.identities = new PersonIdentities();
      provisioning.identities.note('ldap:ada', { groups, attributes: { username: 'ada' } });
      provisioning.use(recording(everything), 'http://hub', root ? { workspaceRoot: root } : {}, { ...places, knownAttributes: new Set(['username']) });

      return provisioning.keepsFilesOf('ldap:ada');
    };

    const home = place('home', { path: '/homes/{identity.username}', access: 'read-write' });

    assert.equal(keeps({}), false, 'scratch space');
    assert.equal(keeps({ keepsWorkspace: true }), true, 'a backing for projects, or a process on the server’s disk');
    assert.equal(keeps({ locations: [home] }, '/homes/{identity.username}/pengy'), true, 'the root is inside their home');
    assert.equal(keeps({ locations: [home] }, '/workspace'), false, 'the root is somewhere else');
    assert.equal(
      keeps({ locations: [{ ...home, visibleTo: ['group:staff'] }] }, '/homes/{identity.username}/pengy', ['guests']),
      false,
      'a location they cannot see'
    );
    assert.equal(keeps({ locations: [{ ...home, visibleTo: ['group:staff'] }] }, '/homes/{identity.username}/pengy', ['staff']), true);
  });
});
