// What a container sends to be kept is unpacked again by its next one, so it is checked here: names, sizes, paths and links.
import { isRecord } from '@mempengy/shared/guards';
import { placeInFolder, readArchive } from '../../archive-files';
import { NAME as PLUGIN_NAME } from '../../plugins/catalog';
import { isSkillName, MAX_BYTES } from '../../skills-library';
import { ARCHIVE_LIMITS, PLUGIN_RECORD_FILE, type ContainerArchive } from '../protocol';

/** A record is a few hundred bytes of names and dates. */
const MAX_RECORD_BYTES = 256 * 1024;

const refuse = (reason: string): never => {
  throw new Error(`The archive cannot be kept: ${reason}.`);
};

const isOutside = (name: string) => placeInFolder(name) === undefined;

/** Walks every entry, and gives back the record at the root when there is one. */
async function readEntries(bytes: Uint8Array): Promise<{ names: Set<string>; record: string | undefined }> {
  const { files, names } = await readArchive(bytes, ARCHIVE_LIMITS, (path) => path === PLUGIN_RECORD_FILE);
  const record = files.get(PLUGIN_RECORD_FILE)?.content;
  if (record && record.length > MAX_RECORD_BYTES) {
    refuse('its record is too large');
  }

  return { names, record: record?.toString('utf8') };
}

function parseRecord(text: string | undefined): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text ?? '');
  } catch {
    parsed = undefined;
  }

  return isRecord(parsed) ? parsed : refuse('it has no record');
}

/** A plugin's record must say it is the plugin of that folder: the folder is made of the two names. */
function checkPlugin(name: string, record: Record<string, unknown>): void {
  const { name: plugin, marketplace, key, folder, skills } = record;
  if (typeof plugin !== 'string' || typeof marketplace !== 'string' || !PLUGIN_NAME.test(plugin) || !PLUGIN_NAME.test(marketplace)) {
    refuse('its record names no plugin');
  }

  if (folder !== name || name !== `${marketplace}__${plugin}` || key !== `${plugin}@${marketplace}`) {
    refuse('its record is of another plugin');
  }

  if (!Array.isArray(skills) || !skills.every((skill) => typeof skill === 'string' && !isOutside(skill))) {
    refuse('its record lists skills outside it');
  }
}

function checkMarketplace(name: string, record: Record<string, unknown>, names: Set<string>): void {
  const source = isRecord(record.source) ? record.source : {};
  const isKnownSource =
    (source.type === 'github' && typeof source.repo === 'string') || (source.type === 'url' && typeof source.url === 'string' && /^https?:/.test(source.url));
  if (record.name !== name || !isKnownSource) {
    refuse('its record is of another marketplace');
  }

  if (!names.has('marketplace.json')) {
    refuse('it has no catalog');
  }
}

/** Throws for an archive that may not be kept; says whether a new plugin starts switched on. */
export async function checkArchive(kind: ContainerArchive['kind'], name: string, bytes: Uint8Array): Promise<{ isEnabled: boolean }> {
  const isSkill = kind === 'skill' || kind === 'githubSkill';
  // `github` is the folder the GitHub skills are kept in, beside the user's own.
  const isNamed = isSkill ? isSkillName(name) && name !== 'github' : PLUGIN_NAME.test(name) || (kind === 'plugin' && name.length <= 130);
  const limit = isSkill ? MAX_BYTES : ARCHIVE_LIMITS.bytes;
  if (!isNamed || isOutside(name) || name.includes('/') || bytes.byteLength > limit) {
    throw new Error(`The ${kind} has a name or a size that cannot be kept.`);
  }

  const { names, record } = await readEntries(bytes).catch((error: unknown) => refuse(error instanceof Error ? error.message : 'it is not a zip'));
  if (kind === 'skill') {
    return { isEnabled: true };
  }

  const parsed = parseRecord(record);
  if (kind === 'githubSkill') {
    if (typeof parsed.repo !== 'string') {
      refuse('its record names no repository');
    }

    return { isEnabled: true };
  }

  if (kind === 'plugin') {
    checkPlugin(name, parsed);
  } else {
    checkMarketplace(name, parsed, names);
  }

  return { isEnabled: parsed.enabled !== false };
}
