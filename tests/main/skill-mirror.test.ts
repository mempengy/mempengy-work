import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { SkillMirror } from '../../src/main/skill-mirror';
import { toolSetup } from '../../src/main/tool-setup';
import { SandboxManager, scrubbedEnv } from '../../src/main/sandbox';

const put = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pengy-mirror-')));
  const data = join(root, 'user data');
  const mirror = new SkillMirror(join(root, 'user data-skills'), { user: join(data, 'skills'), plugins: join(data, 'plugins') });
  put(join(data, 'skills', 'github', 'demo', 'scripts', 'run.sh'), 'echo ran\n');
  put(join(data, 'skills', 'other', 'SKILL.md'), 'other');
  put(join(data, 'plugins', 'p', 'skills', 'x', 'SKILL.md'), 'x');

  return { root, data, mirror };
}

test('the copy follows which skills are on and what is in them', () => {
  const { root, data, mirror } = setup();
  const script = join(mirror.root, 'user', 'github', 'demo', 'scripts', 'run.sh');
  mirror.sync(['/skills/user/github/demo/', '/skills/user/other/', '/skills/plugins/p/skills/x/', '/.pengy/skills/local/']);
  assert.equal(readFileSync(script, 'utf8'), 'echo ran\n');
  assert.ok(existsSync(join(mirror.root, 'plugins', 'p', 'skills', 'x', 'SKILL.md')));

  put(join(data, 'skills', 'github', 'demo', 'scripts', 'run.sh'), 'echo changed\n');
  mirror.sync(['/skills/user/github/demo/']);
  assert.equal(readFileSync(script, 'utf8'), 'echo changed\n');
  assert.ok(!existsSync(join(mirror.root, 'user', 'other')));
  assert.ok(!existsSync(join(mirror.root, 'plugins')));
  rmSync(root, { recursive: true, force: true });
});

test('a sandboxed command runs a skill script but cannot change it or read the original', { skip: process.platform !== 'darwin' }, async () => {
  const { root, data, mirror } = setup();
  mirror.sync(['/skills/user/github/demo/']);
  const workspace = join(root, 'ws');
  mkdirSync(workspace);
  const sandbox = new SandboxManager({ denyReadPaths: [data], toolSetup: toolSetup(join(root, 'cache'), mirror.root) });
  const sh = (command: string) => sandbox.execute({ command, cwd: workspace, env: scrubbedEnv() }, workspace, { enabled: true, network: false });
  const script = '"$PENGY_SKILLS/user/github/demo/scripts/run.sh"';
  const ran = await sh(`sh ${script}`);
  assert.equal(ran.exitCode, 0, ran.output);
  assert.match(ran.output, /ran/);
  assert.notEqual((await sh(`echo bad >> ${script}`)).exitCode, 0);
  assert.notEqual((await sh(`cat "${join(data, 'skills', 'other', 'SKILL.md')}"`)).exitCode, 0);
  const cache = await sh('mkdir -p "$UV_CACHE_DIR/sdists-v9" && touch "$UV_CACHE_DIR/sdists-v9/.git"');
  assert.equal(cache.exitCode, 0, cache.output);
  await sandbox.dispose();
  rmSync(root, { recursive: true, force: true });
});
