// A skill as a person hands it over in a file: a zip of its folder, or its SKILL.md alone.
import { copy } from '@mempengy/themes/active';
import { readArchive, type ArchivedFile } from './archive-files';
import { assertSkillText, isSkillName, MAX_BYTES, MAX_FILES, parseSkillText } from './skills-library';

export interface UploadedSkill {
  name: string;
  /** By path inside the skill's folder. */
  files: Map<string, ArchivedFile>;
}

const SKILL_FILE = 'SKILL.md';

/** The folder of the archive that holds the skill: its root, or the one folder that holds it all. */
function rootOf(paths: string[]): string {
  if (paths.includes(SKILL_FILE)) {
    return '';
  }

  const top = paths.find((path) => path.split('/').length === 2 && path.endsWith(`/${SKILL_FILE}`));
  const prefix = top?.slice(0, -SKILL_FILE.length);
  if (!prefix || !paths.every((path) => path.startsWith(prefix))) {
    throw new Error(copy.system.skills.noSkillInFolder);
  }

  return prefix;
}

async function unzipped(bytes: Uint8Array): Promise<Map<string, ArchivedFile>> {
  const { files } = await readArchive(bytes, { unpackedBytes: MAX_BYTES, files: MAX_FILES }).catch(() => {
    throw new Error(copy.system.skills.folderTooLarge(MAX_FILES));
  });
  const prefix = rootOf([...files.keys()]);

  return new Map([...files].map(([path, file]) => [path.slice(prefix.length), file]));
}

export async function skillFromUpload(fileName: string, bytes: Uint8Array): Promise<UploadedSkill> {
  const isAlone = /\.md$/i.test(fileName);
  const files = isAlone ? new Map([[SKILL_FILE, { content: Buffer.from(bytes), isExecutable: false }]]) : await unzipped(bytes);
  const text = files.get(SKILL_FILE)!.content.toString('utf8');
  assertSkillText(text);
  const { name } = parseSkillText(text)!;
  if (!isSkillName(name)) {
    throw new Error(copy.system.skills.nameRule);
  }

  return { name, files };
}
