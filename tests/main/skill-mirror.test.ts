import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { SkillMirror } from '@mempengy/core/skill-mirror';
import { toolSetup } from '@mempengy/core/tool-setup';
import { SandboxManager, scrubbedEnv } from '@mempengy/core/sandbox';

const put = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pengy-mirror-')));
  const dataDir = join(root, 'user data');
  const mirror = new SkillMirror(join(root, 'user data-skills'), { user: join(dataDir, 'skills'), plugins: join(dataDir, 'plugins') });
  put(join(dataDir, 'skills', 'github', 'demo', 'scripts', 'run.sh'), 'echo ran\n');
  put(join(dataDir, 'skills', 'other', 'SKILL.md'), 'other');
  put(join(dataDir, 'plugins', 'p', 'skills', 'x', 'SKILL.md'), 'x');

  // oxlint-disable-next-line id-denylist -- `data` is the fixture property the tests read, and property keys are kept
  return { root, data: dataDir, mirror };
}

test('the copy follows which skills are on and what is in them', async () => {
  const { root, data: dataDir, mirror } = setup();
  const script = join(mirror.root, 'user', 'github', 'demo', 'scripts', 'run.sh');
  await mirror.sync(['/skills/user/github/demo/', '/skills/user/other/', '/skills/plugins/p/skills/x/', '/.pengy/skills/local/']);
  assert.equal(readFileSync(script, 'utf8'), 'echo ran\n');
  assert.ok(existsSync(join(mirror.root, 'plugins', 'p', 'skills', 'x', 'SKILL.md')));

  put(join(dataDir, 'skills', 'github', 'demo', 'scripts', 'run.sh'), 'echo changed\n');
  await mirror.sync(['/skills/user/github/demo/']);
  assert.equal(readFileSync(script, 'utf8'), 'echo changed\n');
  assert.ok(!existsSync(join(mirror.root, 'user', 'other')));
  assert.ok(!existsSync(join(mirror.root, 'plugins')));
  rmSync(root, { recursive: true, force: true });
});

test('a sandboxed command runs a skill script but cannot change it or read the original', { skip: process.platform !== 'darwin' }, async () => {
  const { root, data: dataDir, mirror } = setup();
  await mirror.sync(['/skills/user/github/demo/']);
  const workspace = join(root, 'ws');
  mkdirSync(workspace);
  const sandbox = new SandboxManager({
    denyReadPaths: [dataDir],
    toolSetup: toolSetup({
      cache: join(root, 'cache'),
      skillsMirror: mirror.root,
      skillCopies: join(root, 'skill-copies'),
      workspaces: join(root, 'workspaces')
    })
  });
  const sh = (command: string) => sandbox.execute({ command, cwd: workspace, env: scrubbedEnv() }, workspace, { enabled: true, network: false });
  const script = '"$PENGY_SKILLS/user/github/demo/scripts/run.sh"';
  const ran = await sh(`sh ${script}`);
  assert.equal(ran.exitCode, 0, ran.output);
  assert.match(ran.output, /ran/);
  const scriptWrite = await sh(`echo bad >> ${script}`);
  assert.notEqual(scriptWrite.exitCode, 0);
  const otherSkillRead = await sh(`cat "${join(dataDir, 'skills', 'other', 'SKILL.md')}"`);
  assert.notEqual(otherSkillRead.exitCode, 0);
  const cache = await sh('mkdir -p "$UV_CACHE_DIR/sdists-v9" && touch "$UV_CACHE_DIR/sdists-v9/.git"');
  assert.equal(cache.exitCode, 0, cache.output);
  await sandbox.dispose();
  rmSync(root, { recursive: true, force: true });
});

test('overlapping mirror requests finish in order and keep the latest selection', async (context) => {
  const { root, mirror } = setup();
  context.after(() => rmSync(root, { recursive: true, force: true }));
  await Promise.all([mirror.sync(['/skills/user/github/demo/']), mirror.sync(['/skills/user/other/'])]);
  assert.ok(!existsSync(join(mirror.root, 'user', 'github')));
  assert.ok(existsSync(join(mirror.root, 'user', 'other', 'SKILL.md')));
});
