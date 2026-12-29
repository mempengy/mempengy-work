// Runs only in the disposable deployment made by deploy/agent-smoke.sh.
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { eventually, signIn } from './container-server';

const name = process.env.PENGY_SMOKE_NAME!;
const isDocker = process.env.PENGY_SMOKE_KIND === 'docker';
const url = `http://127.0.0.1:${process.env.PENGY_SMOKE_PORT}`;
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const kube = (...args: string[]) => execFileSync('kubectl', ['-n', name, ...args], { encoding: 'utf8' }).trim();
const hub = isDocker ? `${name}-hub` : 'deployment/trial-hub';
const logs = () => (isDocker ? docker('logs', hub) : kube('logs', hub)).slice(-2000);
let forward: ChildProcess | undefined;

function connect() {
  if (!isDocker) {
    forward?.kill('SIGKILL');
    forward = spawn('kubectl', ['-n', name, 'port-forward', 'service/trial-hub', `${process.env.PENGY_SMOKE_PORT}:47800`], { stdio: 'ignore' });
  }
}

const ready = () =>
  eventually(
    () =>
      fetch(`${url}/readyz`).then(
        (response) => response.ok,
        () => false
      ),
    'the hub',
    logs
  );
const agentName = () =>
  isDocker
    ? docker('inspect', '--format', '{{range $key, $value := .NetworkSettings.Networks}}{{$key}} {{end}}', hub)
        .split(' ')
        .find((entry) => entry.startsWith('pengy-agent-'))!
    : kube('get', 'pods', '-l', 'mempengy/role=agent', '-o', 'jsonpath={.items[0].metadata.name}');

async function run() {
  connect();
  await ready();
  const person = await signIn(url, 'token', process.env.PENGY_SMOKE_TOKEN!);
  try {
    const added = await person.call<{ settings: { customProviders: { id: string }[] } }>(
      'providers:addCustom',
      'Fake',
      'http://vendor:8080/v1',
      'fake-model-key'
    );
    await person.call('settings:update', { activeModel: `${added.settings.customProviders[0].id}:fake-model` });
    const { id } = await person.call<{ id: string }>('threads:create', 'Smoke', null);
    await person.call('threads:setPermission', id, 'auto');
    await person.call('chat:attach');
    const say = (text: string) => person.call('chat:submit', id, text, []);
    const heard = (text: string) => eventually(() => person.heard(id).includes(text), text, logs);
    await say('RUN: echo agent-$((6*7))');
    await heard('agent-42');
    assert.match(person.heard(id), /"phase":"session"/);
    const agent = agentName();
    assert.match(agent, /^pengy-agent-/);
    const execute = (...args: string[]) => (isDocker ? docker('exec', agent, ...args) : kube('exec', agent, '--', ...args));
    assert.equal(execute('id', '-u'), '1001');
    const proxy = isDocker ? `http://${name}-proxy:3128` : 'http://trial-proxy:3128';
    const check = (target: string) => execute('curl', '-sS', '--max-time', '5', '-x', proxy, '-o', '/dev/null', '-w', '%{http_code}', target);
    assert.equal(check('http://127.0.0.1/'), '403');
    assert.equal(check('http://vendor:8080/'), '403');
    assert.equal(check('https://registry.npmjs.org/'), '200');
    for (const target of ['http://vendor:8080/', 'http://169.254.169.254/', 'https://registry.npmjs.org/']) {
      assert.throws(() => execute('curl', '-fsS', '--max-time', '3', target), target);
    }

    console.log('Agent tool, user and network checks passed');
    await say('HOLD during shutdown');
    await eventually(() => (isDocker ? docker('logs', `${name}-vendor`) : kube('logs', 'vendor')).includes('holding'), 'the vendor to hold the turn');
    if (isDocker) {
      docker('kill', agent);
    } else {
      kube('delete', 'pod', agent, '--grace-period=0', '--force');
    }

    await heard('run_interrupted');
    const snapshot = await person.call<{ state: { isLost: boolean } }>('chat:snapshot', id);
    assert.equal(snapshot.state.isLost, true);
    console.log('Interrupted turn recovered');
    await say('RUN: echo replacement-$((6*7))');
    await heard('replacement-42');
    assert.notEqual(agentName(), agent);
    if (isDocker) {
      assert.equal(docker('network', 'ls', '--filter', `name=${agent}`, '-q'), '');
    }

    const replacement = agentName();
    await say('HOLD during hub restart');
    await eventually(() => (isDocker ? docker('logs', `${name}-vendor`) : kube('logs', 'vendor')).includes('holding 2'), 'the vendor to hold the turn');
    if (isDocker) {
      docker('kill', hub);
      docker('start', hub);
    } else {
      const pod = kube('get', 'pod', '-l', 'app.kubernetes.io/component=hub', '-o', 'jsonpath={.items[0].metadata.name}');
      kube('delete', 'pod', pod, '--force', '--grace-period=0');
      kube('rollout', 'status', hub, '--timeout=60s');
      connect();
    }

    await ready();
    await person.listen();
    await eventually(
      async () => {
        const result = await person.attempt('chat:attach');

        return result.ok;
      },
      'the window to reconnect',
      logs
    );
    if (isDocker) {
      docker('exec', `${name}-vendor`, 'touch', '/tmp/release');
    } else {
      kube('exec', 'vendor', '--', 'touch', '/tmp/release');
    }

    await eventually(
      async () => JSON.stringify(await person.call('chat:snapshot', id)).includes('answer to: HOLD during hub restart'),
      'the original turn to finish',
      logs
    );
    assert.equal(agentName(), replacement);
    console.log('The same agent finished the turn after the hub was killed');
  } finally {
    person.close();
    if (isDocker) {
      const agent = agentName();
      if (agent) {
        docker('rm', '-fv', agent);
        docker('network', 'disconnect', '-f', agent, hub);
        docker('network', 'disconnect', '-f', agent, `${name}-proxy`);
        docker('network', 'rm', agent);
      }
    }
  }
}

try {
  await run();
} finally {
  forward?.kill('SIGKILL');
}
