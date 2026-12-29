// What a user's archives hold that a window is shown: read in memory, nothing unpacked to disk. An archive never changes, so each is
// read once.
import { posix } from 'node:path';
import { isRecord } from '@mempengy/shared/guards';
import { readArchive, type ArchivedFile } from '../../archive-files';
import { isCatalogEntry, type CatalogEntry } from '../../plugins/catalog';
import type { InstalledRecord, MarketplaceRecord } from '../../plugins/records';
import { describeOrigin, parseSkillText, type GithubSource } from '../../skills-library';
import { ARCHIVE_LIMITS, PLUGIN_RECORD_FILE, type ContainerArchive } from '../protocol';
import type { UserArchives } from './archives';

export type ArchivedFiles = Map<string, ArchivedFile>;

export interface KeptSkill {
  name: string;
  text: string;
  hash: string;
  header: { name: string; description: string } | null;
}

export interface KeptGithubSkill extends KeptSkill {
  origin: string | undefined;
}

export interface KeptPlugin {
  record: InstalledRecord;
  files: ArchivedFiles;
}

export interface KeptMarketplace {
  record: MarketplaceRecord;
  /** `marketplace.json`, as it is. */
  catalog: Record<string, unknown> | undefined;
  entries: CatalogEntry[];
}

export interface ExtensionIndex {
  skills: KeptSkill[];
  githubSkills: KeptGithubSkill[];
  plugins: KeptPlugin[];
  marketplaces: KeptMarketplace[];
}

export const textOf = (files: ArchivedFiles, path: string): string | undefined => files.get(posix.normalize(path))?.content.toString('utf8');

export function jsonOf(files: ArchivedFiles, path: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(textOf(files, path) ?? '') as unknown;

    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** What is shown is in skill files and manifests. A marketplace's repository is the container's business. */
const isShown = (path: string) => !path.startsWith('repo/') && (path.endsWith('.json') || posix.basename(path) === 'SKILL.md');

export class ExtensionReader {
  private index: ExtensionIndex = { skills: [], githubSkills: [], plugins: [], marketplaces: [] };
  private listed = '[]';
  private readonly files = new Map<string, ArchivedFiles>();

  constructor(
    private readonly archives: Pick<UserArchives, 'list' | 'read'>,
    private readonly ownerId: string
  ) {}

  get current(): ExtensionIndex {
    return this.index;
  }

  async load(): Promise<ExtensionIndex> {
    const listing = await this.archives.list();
    const listed = JSON.stringify(listing);
    if (listed !== this.listed) {
      const { index, isComplete } = await this.indexOf(listing);
      this.index = index;
      // What could not be read now is tried again the next time.
      this.listed = isComplete ? listed : '[]';
    }

    return this.index;
  }

  private async filesOf(hash: string): Promise<ArchivedFiles | undefined> {
    const known = this.files.get(hash);
    if (known) {
      return known;
    }

    const bytes = await this.archives.read(this.ownerId, hash);
    if (!bytes) {
      return undefined;
    }

    const { files } = await readArchive(bytes, ARCHIVE_LIMITS, isShown);
    this.files.set(hash, files);

    return files;
  }

  private async indexOf(listing: ContainerArchive[]): Promise<{ index: ExtensionIndex; isComplete: boolean }> {
    const index: ExtensionIndex = { skills: [], githubSkills: [], plugins: [], marketplaces: [] };
    let isComplete = true;
    for (const archive of listing) {
      const files = await this.filesOf(archive.hash).catch((error: unknown) => {
        console.warn(`[control] Could not read ${archive.kind} ${archive.name}:`, error);
        isComplete = false;

        return undefined;
      });
      if (files) {
        addTo(index, archive, files);
      }
    }

    index.plugins.sort((first, second) => first.record.installedAt - second.record.installedAt);
    index.marketplaces.sort((first, second) => first.record.addedAt - second.record.addedAt);
    const kept = new Set(listing.map((archive) => archive.hash));
    for (const hash of this.files.keys()) {
      if (!kept.has(hash)) {
        this.files.delete(hash);
      }
    }

    return { index, isComplete };
  }
}

function addTo(index: ExtensionIndex, { kind, name, hash, isEnabled }: ContainerArchive, files: ArchivedFiles): void {
  if (kind === 'skill') {
    const text = textOf(files, 'SKILL.md') ?? '';
    index.skills.push({ name, hash, text, header: parseSkillText(text) });

    return;
  }

  if (kind === 'githubSkill') {
    const text = textOf(files, 'SKILL.md') ?? '';
    const source = jsonOf(files, PLUGIN_RECORD_FILE) as GithubSource | undefined;
    index.githubSkills.push({ name, hash, text, header: parseSkillText(text), origin: source && describeOrigin(source) });

    return;
  }

  // Its shape was checked before the archive was kept.
  const text = textOf(files, PLUGIN_RECORD_FILE);
  if (!text) {
    return;
  }

  if (kind === 'plugin') {
    // The switch is the row's: the record says only how a new plugin started.
    index.plugins.push({ record: { ...(JSON.parse(text) as InstalledRecord), folder: name, enabled: isEnabled }, files });

    return;
  }

  const catalog = jsonOf(files, 'marketplace.json');
  const entries = Array.isArray(catalog?.plugins) ? catalog.plugins.filter(isCatalogEntry) : [];
  index.marketplaces.push({ record: JSON.parse(text) as MarketplaceRecord, catalog, entries });
}
