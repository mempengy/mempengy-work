import { restoreFiles } from './turn-files';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { SkillMirror } from '../../skill-mirror';
import { SkillStore } from '../../skills';
import type { Turn } from './turns';

export async function stageSkills(dataDir: string, turn: Turn) {
  const root = mkdtempSync(join(dataDir, 'skills-'));
  const userSkillsDir = join(root, 'skills');
  const pluginsDir = join(root, 'plugins', 'installed');
  const builtinSkillsDir = join(process.cwd(), 'skills');
  const mirror = new SkillMirror(join(root, 'shell'), { builtin: builtinSkillsDir, user: userSkillsDir, plugins: pluginsDir });
  const dispose = () => rmSync(root, { recursive: true, force: true });
  try {
    const files = turn.extensions ?? [];
    if (files.some(({ path }) => !/^(skills|plugins\/installed)\//.test(path))) {
      throw new Error('Invalid extension file.');
    }

    restoreFiles(root, files);
    const skills = new SkillStore(userSkillsDir, {
      getWorkspace: () => turn.options.workspace,
      getDisabled: () => [],
      setDisabled: () => undefined
    });
    const project = skills.sources(turn.options.workspace).filter((source) => source.startsWith('/.pengy/skills/'));
    const sources = [...(turn.skillSources ?? []), ...project];
    await mirror.sync(sources);

    return { userSkillsDir, pluginsDir, builtinSkillsDir, skillSources: () => sources, shellRoot: mirror.root, dispose };
  } catch (failure) {
    dispose();
    throw failure;
  }
}
