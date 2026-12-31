// The Helm chart (deploy/kubernetes/mempengy) and every example values file next to it. Each example must render, its Hub config must be
// one the server accepts, and the values the chart refuses must be refused for the reason given. Needs `helm` (HELM_BIN, else the PATH);
// without it these tests are skipped, and the `containers` CI job, which has it, runs them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse, parseAllDocuments } from 'yaml';
import { parseHubConfig } from '@mempengy/server/hub/config';
import { fromRoot } from './support/repo-paths';

const helm = process.env.HELM_BIN ?? 'helm';
const chart = fromRoot('deploy/kubernetes/mempengy');
const isHelmAvailable = spawnSync(helm, ['version', '--short']).status === 0;
const skip = isHelmAvailable ? false : 'helm is not installed';

interface Manifest {
  kind: string;
  metadata: { name: string; namespace?: string };
}

/** One top-level field of a manifest (`data`, `spec`, `rules`...), read by name. */
function field<Value>(manifest: Manifest | undefined, name: string): Value {
  return Reflect.get(manifest ?? {}, name) as Value;
}

function hubConfigOf(manifests: Manifest[]): string | undefined {
  const files = field<Record<string, string> | undefined>(
    manifests.find((manifest) => manifest.kind === 'ConfigMap'),
    'data'
  );

  return files?.['hub.yaml'];
}

function render(valueArguments: string[]): { manifests: Manifest[]; error: string } {
  const result = spawnSync(helm, ['template', 'release', chart, '-n', 'pengy', '--kube-version', '1.30.0', '--set', 'secrets.create=true', ...valueArguments], {
    encoding: 'utf8'
  });
  if (result.status !== 0) {
    return { manifests: [], error: result.stderr };
  }

  const manifests = parseAllDocuments(result.stdout)
    .map((document) => document.toJS() as Manifest | null)
    .filter((manifest): manifest is Manifest => Boolean(manifest));

  return { manifests, error: '' };
}

const examples = readdirSync(join(chart, 'examples')).filter((file) => file.endsWith('.yaml'));

test('the chart has an example for every topology and every bundled authenticator', { skip }, () => {
  for (const name of [
    'topology-agent-in-container',
    'topology-hub-provisioned',
    'topology-hub-ha',
    'auth-token',
    'auth-oidc',
    'auth-oidc-cognito',
    'auth-oauth2-github',
    'auth-saml',
    'auth-multiple',
    'auth-custom-module',
    'storage-nfs-home',
    'policy-git-and-models'
  ]) {
    assert.ok(examples.includes(`${name}.yaml`), `missing example ${name}`);
  }
});

for (const example of examples) {
  test(`example ${example} renders, and its Hub config is one the server accepts`, { skip }, () => {
    const { manifests, error } = render(['-f', join(chart, 'examples', example)]);
    assert.equal(error, '');

    const deployment = manifests.find((manifest) => manifest.kind === 'Deployment');
    assert.ok(deployment, 'no server Deployment');
    const containers = field<{
      template: { spec: { containers: { env?: { name: string; value?: string; valueFrom?: { fieldRef?: { fieldPath: string } } }[] }[] } };
    }>(deployment, 'spec').template.spec.containers;
    const env = containers[0]?.env ?? [];
    assert.equal(env.find((entry) => entry.name === 'PENGY_POD_IP')?.valueFrom?.fieldRef?.fieldPath, 'status.podIP');
    assert.equal(env.find((entry) => entry.name === 'PENGY_PEER_URL')?.value, 'http://$(PENGY_POD_IP):47800');

    const config = hubConfigOf(manifests);
    if (config) {
      const hub = parseHubConfig(config, '/config');
      assert.ok(hub.authenticators.length > 0, 'a Hub with no authenticator');
    }

    for (const manifest of manifests) {
      assert.ok(manifest.metadata.name.length <= 63, `${manifest.kind} name is too long`);
    }
  });
}

test('the Cognito example reads groups from the claim Cognito sends and keeps its secret out of the file', { skip }, () => {
  const { manifests } = render(['-f', join(chart, 'examples/auth-oidc-cognito.yaml')]);
  const config = hubConfigOf(manifests) ?? '';
  const hub = parseHubConfig(config, '/config');
  assert.equal(hub.authenticators[0].id, 'cognito');
  assert.match(config, /groupsClaim: cognito:groups/);
  assert.match(config, /env: COGNITO_CLIENT_SECRET/);
  assert.doesNotMatch(config, /clientSecret: [^\s{]/);
});

test('agent pods reach the proxy and hub, and the proxy has no access to server secrets', { skip }, () => {
  const values = ['-f', join(chart, 'examples/topology-agent-in-container.yaml'), '--set', 'hub.config.compute.runtimeClassName=gvisor'];
  const { manifests, error } = render(values);
  assert.equal(error, '');
  assert.equal(parseHubConfig(hubConfigOf(manifests)!, '/config').compute.runtimeClassName, 'gvisor');
  const proxy = manifests.find((manifest) => manifest.kind === 'Deployment' && manifest.metadata.name.endsWith('-proxy'));
  assert.equal(field<{ replicas: number }>(proxy, 'spec').replicas, 1);
  assert.match(JSON.stringify(proxy), /registry.npmjs.org,github.com/);
  assert.doesNotMatch(JSON.stringify(proxy), /secretRef|secretKeyRef|envFrom/);
  const policy = manifests.find((manifest) => manifest.kind === 'NetworkPolicy' && manifest.metadata.name.endsWith('-computers'));
  assert.match(JSON.stringify(policy), /3128/);
  assert.doesNotMatch(JSON.stringify(policy), /ipBlock/);
  assert.match(render([...values, '--set', 'networkPolicy.enabled=false']).error, /needs NetworkPolicy/);
});

test('the outgoing proxy replica count can be configured and must be positive', { skip }, () => {
  const values = ['-f', join(chart, 'examples/topology-agent-in-container.yaml')];
  const { manifests, error } = render([...values, '--set', 'proxy.replicaCount=3']);
  assert.equal(error, '');
  const proxy = manifests.find((manifest) => manifest.kind === 'Deployment' && manifest.metadata.name.endsWith('-proxy'));
  assert.equal(field<{ replicas: number }>(proxy, 'spec').replicas, 3);
  assert.match(render([...values, '--set', 'proxy.replicaCount=0']).error, /replicaCount/);
});

test('structured modules and workspace settings reach the hub and workspace configuration', { skip }, () => {
  const values = [
    '-f',
    join(chart, 'examples/topology-agent-in-container.yaml'),
    '--set',
    'resourceNamePrefix=custom',
    '--set',
    'hub.config.compute.podNamePrefix=agent-',
    '--set',
    'workspace.image.tag=workspace-tag',
    '--set',
    'hub.config.authenticators.custom.module=/opt/modules/auth.mjs',
    '--set',
    'models.config.modelAuthorizers.custom.module=/opt/modules/authorizer.mjs',
    '--set-json',
    'hub.extraVolumes=[{"name":"modules","configMap":{"name":"custom-modules"}}]',
    '--set-json',
    'hub.extraVolumeMounts=[{"name":"modules","mountPath":"/opt/modules","readOnly":true}]'
  ];
  const { manifests, error } = render(values);
  assert.equal(error, '');
  const configMap = manifests.find((manifest) => manifest.kind === 'ConfigMap');
  const files = field<Record<string, string>>(configMap, 'data');
  const hub = parseHubConfig(files['hub.yaml'], '/config');
  assert.equal(hub.compute.podNamePrefix, 'agent-');
  assert.equal(hub.compute.image, 'ghcr.io/mempengy/mempengy-work-server:workspace-tag');
  assert.equal(hub.authenticators.find((item) => item.id === 'custom')?.module, '/opt/modules/auth.mjs');
  assert.equal(parse(files['providers.yaml']).modelAuthorizers.custom.module, '/opt/modules/authorizer.mjs');
  const deployment = manifests.find((manifest) => manifest.kind === 'Deployment' && manifest.metadata.name === 'custom-hub');
  assert.match(JSON.stringify(deployment), /custom-modules/);
  assert.match(JSON.stringify(deployment), /\/opt\/modules/);
  assert.match(render([...values, '--set', 'hub.config.compute.podNamePrefix=INVALID']).error, /podNamePrefix/);
});

test('models.config.providers supports autoPopulateModels with allowedModels and partial overrides', { skip }, () => {
  const providerJson = JSON.stringify([
    {
      id: 'company',
      name: 'Company models',
      protocol: 'openai-compatible',
      baseUrl: 'https://models.example.org/v1',
      autoPopulateModels: true,
      allowedModels: ['gpt-4o', 'o3-mini'],
      models: [{ id: 'o3-mini', capabilities: { tools: false } }]
    }
  ]);
  const { manifests, error } = render(['-f', join(chart, 'examples/auth-oidc.yaml'), '--set-json', `models.config.providers=${providerJson}`]);
  assert.equal(error, '');
  const configMap = manifests.find((manifest) => manifest.kind === 'ConfigMap');
  const files = field<Record<string, string>>(configMap, 'data');
  const rendered = parse(files['providers.yaml']);
  assert.equal(rendered.providers[0].autoPopulateModels, true);
  assert.deepEqual(rendered.providers[0].allowedModels, ['gpt-4o', 'o3-mini']);
  assert.deepEqual(rendered.providers[0].models, [{ id: 'o3-mini', capabilities: { tools: false } }]);
});

test('the provisioner example fills in what the server needs to start a computer', { skip }, () => {
  const { manifests } = render(['-f', join(chart, 'examples/topology-hub-provisioned.yaml')]);
  const compute = parse(hubConfigOf(manifests) ?? '').compute;
  assert.equal(compute.hubUrl, 'http://release-hub.pengy.svc:47800');
  assert.equal(compute.namespace, 'pengy');
  assert.equal(compute.profiles[0].label, 'Small (1 CPU, 2 GB)');

  const role = manifests.find((manifest) => manifest.kind === 'Role');
  assert.equal(role?.metadata.namespace, 'pengy');
  assert.deepEqual(field<unknown>(role, 'rules'), [{ apiGroups: [''], resources: ['pods'], verbs: ['create', 'get', 'list', 'delete'] }]);
  assert.equal(manifests.filter((manifest) => manifest.kind === 'NetworkPolicy').length, 2);
});

interface NetworkPeer {
  namespaceSelector?: { matchLabels: Record<string, string> };
  podSelector?: { matchLabels: Record<string, string> };
}

/** Whether the server's network policy lets in a pod with these labels from this namespace. The release is in `pengy`. */
function canReachServer(manifests: Manifest[], namespace: string, labels: Record<string, string>): boolean {
  const policy = manifests.find((manifest) => manifest.kind === 'NetworkPolicy' && manifest.metadata.name === 'release-hub');
  const rules = field<{ ingress: { from?: NetworkPeer[] }[] }>(policy, 'spec').ingress;

  return rules.some(
    (rule) =>
      !rule.from ||
      rule.from.some((peer) => {
        const isNamespaceAllowed = peer.namespaceSelector
          ? peer.namespaceSelector.matchLabels['kubernetes.io/metadata.name'] === namespace
          : namespace === 'pengy';

        return isNamespaceAllowed && Object.entries(peer.podSelector?.matchLabels ?? {}).every(([key, value]) => labels[key] === value);
      })
  );
}

test('limiting who reaches the server still lets in computers and helm test, and nobody else', { skip }, () => {
  const provisioned = ['-f', join(chart, 'examples/topology-hub-provisioned.yaml')];
  const computer = { 'app.kubernetes.io/name': 'mempengy-compute' };
  const { manifests } = render(provisioned);
  const testPod = manifests.find((manifest) => manifest.metadata.name === 'release-test');
  const testLabels = field<{ labels: Record<string, string> }>(testPod, 'metadata').labels;
  assert.ok(canReachServer(manifests, 'ingress-nginx', {}));
  assert.ok(canReachServer(manifests, 'pengy', computer));
  assert.ok(canReachServer(manifests, 'pengy', testLabels));
  assert.equal(canReachServer(manifests, 'pengy', { app: 'other' }), false);
  assert.equal(canReachServer(manifests, 'computers', computer), false);

  const elsewhere = render([...provisioned, '--set', 'hub.config.compute.namespace=computers']).manifests;
  assert.ok(canReachServer(elsewhere, 'computers', computer));
  assert.equal(canReachServer(elsewhere, 'computers', { app: 'other' }), false);

  const open = render([...provisioned, '--set-json', 'networkPolicy.serverIngressFrom=[]']).manifests;
  assert.ok(canReachServer(open, 'anywhere', {}));
});

test('pull policy defaults to Always, reaches the started pods, and can be changed', { skip }, () => {
  const provisioned = render(['-f', join(chart, 'examples/topology-hub-provisioned.yaml')]).manifests;
  const deployment = field<{ template: { spec: { containers: { imagePullPolicy: string }[] } } }>(
    provisioned.find((manifest) => manifest.kind === 'Deployment'),
    'spec'
  );
  assert.equal(deployment.template.spec.containers[0].imagePullPolicy, 'Always');
  assert.equal(parse(hubConfigOf(provisioned) ?? '').compute.imagePullPolicy, 'Always');

  const local = render([
    '-f',
    join(chart, 'examples/topology-hub-provisioned.yaml'),
    '--set',
    'workspace.image.pullPolicy=Never',
    '--set',
    'hub.image.pullPolicy=IfNotPresent'
  ]).manifests;
  assert.equal(parse(hubConfigOf(local) ?? '').compute.imagePullPolicy, 'Never');
  assert.equal(
    field<{ template: { spec: { containers: { imagePullPolicy: string }[] } } }>(
      local.find((manifest) => manifest.kind === 'Deployment'),
      'spec'
    ).template.spec.containers[0].imagePullPolicy,
    'IfNotPresent'
  );

  assert.match(render(['--set', 'hub.image.pullPolicy=Sometimes']).error, /pullPolicy/);
});

test('hub and workspace images can be configured independently', { skip }, () => {
  const values = ['-f', join(chart, 'examples/topology-hub-provisioned.yaml'), '--set', 'hub.image.tag=1.2.3'];
  const computeImageOf = (extra: string[]) => parse(hubConfigOf(render([...values, ...extra]).manifests) ?? '').compute.image;
  assert.equal(computeImageOf([]), 'ghcr.io/mempengy/mempengy-work-server:latest');
  assert.equal(computeImageOf(['--set', 'workspace.image.repository=example.com/toolchains']), 'example.com/toolchains:latest');
  assert.equal(computeImageOf(['--set', 'workspace.image.tag=java']), 'ghcr.io/mempengy/mempengy-work-server:java');
});

test('the chart refuses the removed joined-computer configuration', { skip }, () => {
  assert.match(render(['--set', 'joinedCompute.enabled=true']).error, /joinedCompute/);
});

test('models.debugByok turns on the key-sharing log, and is off otherwise', { skip }, () => {
  const environmentOf = (manifests: Manifest[]) =>
    JSON.stringify(
      field<unknown>(
        manifests.find((manifest) => manifest.kind === 'Deployment'),
        'spec'
      )
    );
  assert.doesNotMatch(environmentOf(render(['-f', join(chart, 'examples/auth-oidc.yaml')]).manifests), /PENGY_DEBUG_BYOK/);
  assert.match(environmentOf(render(['-f', join(chart, 'examples/auth-oidc.yaml'), '--set', 'models.debugByok=true']).manifests), /PENGY_DEBUG_BYOK/);
});

test('without a provisioner there is no Role and the pod gets no cluster credentials', { skip }, () => {
  const { manifests } = render(['-f', join(chart, 'examples/auth-oidc.yaml')]);
  assert.equal(
    manifests.some((manifest) => manifest.kind === 'Role'),
    false
  );
  assert.equal(
    field<boolean>(
      manifests.find((manifest) => manifest.kind === 'ServiceAccount'),
      'automountServiceAccountToken'
    ),
    false
  );
});

test('several servers get a rolling update and a disruption budget; one server is replaced, not overlapped', { skip }, () => {
  const several = render(['-f', join(chart, 'examples/topology-hub-ha.yaml')]).manifests;
  assert.equal(
    field<{ strategy: { type: string } }>(
      several.find((manifest) => manifest.kind === 'Deployment'),
      'spec'
    ).strategy.type,
    'RollingUpdate'
  );
  assert.ok(several.some((manifest) => manifest.kind === 'PodDisruptionBudget'));

  const one = render(['-f', join(chart, 'examples/auth-oidc.yaml')]).manifests;
  assert.equal(
    field<{ strategy: { type: string } }>(
      one.find((manifest) => manifest.kind === 'Deployment'),
      'spec'
    ).strategy.type,
    'Recreate'
  );
  assert.equal(
    one.some((manifest) => manifest.kind === 'PodDisruptionBudget'),
    false
  );
});

const REFUSED: [string, string[], RegExp][] = [
  ['several servers without a database', ['--set', 'hub.replicaCount=3'], /needs a Postgres database/],
  ['removed persistence settings', ['--set', 'persistence.enabled=true'], /persistence/],
  ['a Hub with no way to sign in', ['--set', 'hub.config.enabled=true'], /at least one authenticator/],
  ['the removed team preset', ['--set', 'hub.preset=team', '--set', 'hub.config.enabled=true', '--set', 'hub.config.authenticators.a.module=x'], /preset/],
  [
    'the removed solo preset with a provisioner',
    [
      '--set',
      'hub.preset=solo',
      '--set',
      'hub.config.enabled=true',
      '--set',
      'hub.acknowledgeSharedTrust=true',
      '--set',
      'hub.config.authenticators.a.module=x',
      '--set',
      'hub.config.compute.provisioner=kubernetes'
    ],
    /preset/
  ],
  ['Hub settings without a Hub', ['--set', 'hub.config.storage.quota=1GB'], /only apply with hub.config.enabled/],
  ['no keys for the server', ['--set', 'secrets.create=false', '--set', 'secrets.existingSecret='], /secrets.existingSecret/]
];

test('multi-replica SAML and proxy.allowedPorts render cleanly', { skip }, () => {
  const saml = render(['-f', join(chart, 'examples/auth-saml.yaml'), '--set', 'hub.replicaCount=2', '--set', 'database.secretName=db']);
  assert.equal(saml.error, '');

  const proxy = render([
    '-f',
    join(chart, 'examples/provisioner.yaml'),
    '--set',
    'database.secretName=db',
    '--set',
    'networkPolicy.enabled=true',
    '--set',
    'proxy.enabled=true',
    '--set',
    'proxy.allowedPorts={443,8443}'
  ]);
  assert.equal(proxy.error, '');
  const proxyDeployment = proxy.manifests.find((manifest) => manifest.kind === 'Deployment' && manifest.metadata.name.endsWith('-proxy'));
  const containers = field<{ template: { spec: { containers: { env?: { name: string; value?: string }[] }[] } } }>(proxyDeployment, 'spec').template.spec
    .containers;
  assert.equal(containers[0].env?.find((entry) => entry.name === 'PENGY_PROXY_ALLOWED_PORTS')?.value, '443,8443');
});

for (const [name, valueArguments, reason] of REFUSED) {
  test(`the chart refuses ${name}`, { skip }, () => {
    const { error } = render(valueArguments);
    assert.match(error, reason);
  });
}

test('each hub uses ephemeral storage and no persistent claim', { skip }, () => {
  for (const count of [1, 2]) {
    const { manifests, error } = render(['--set', `hub.replicaCount=${count}`, '--set', 'database.secretName=db']);
    assert.equal(error, '');
    assert.equal(
      manifests.some((manifest) => manifest.kind === 'PersistentVolumeClaim'),
      false
    );
    const deployment = manifests.find((manifest) => manifest.kind === 'Deployment' && manifest.metadata.name.endsWith('-hub'));
    const spec = field<{ template: { spec: { volumes: { name: string; emptyDir?: object }[] } } }>(deployment, 'spec');
    assert.deepEqual(spec.template.spec.volumes.find((volume) => volume.name === 'data')?.emptyDir, {});
  }
});
