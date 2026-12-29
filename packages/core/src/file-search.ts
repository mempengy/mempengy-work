import { basename, dirname, join } from 'node:path';
import type { ThreadMode } from '@mempengy/shared/events';
import type { FileHit } from '@mempengy/shared/ipc';
import type { ThreadStore } from './threads';
import type { ProjectStore } from './projects';
import type { WorkspacePanel, WorkspaceSearch } from './workspace';

/** How long a folder's list of files is used again, so that typing does not walk the folder for each letter. */
const KEEP_MS = 30_000;
const MAX_LISTED = 20_000;
/** Matches whose age is looked up to order them. */
const MAX_DATED = 500;

/** A folder to look in, and whose it is. `prefix` goes before a file's path to make the one a file tab takes. */
interface Folder {
  dir: string;
  prefix: string;
  /** Shown before the file's directory, to tell an added folder from the main one. */
  label: string;
  projectId: string | null;
  threadId: string | null;
}

type Candidate = FileHit & { absolutePath: string; isHere: boolean; rank: number };

const plain = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** 0 when the name starts with the first word, 1 when a word of the name does, else 2. */
function rankOf(name: string, term: string): number {
  const spaced = plain(name.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2'));
  if (plain(name).startsWith(term)) {
    return 0;
  }

  return spaced.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(term)) ? 1 : 2;
}

/** Finds files by name across the folders of a mode: every project's, and those of chats outside any project. */
export class FileSearch {
  private listed = new Map<string, { at: number; files: Promise<string[]> }>();

  constructor(
    private options: {
      projects: Pick<ProjectStore, 'tree' | 'mainFolderOf' | 'scratchFolderOf' | 'canUse'>;
      threads: Pick<ThreadStore, 'list'>;
      search: Pick<WorkspaceSearch, 'files'>;
      panel: Pick<WorkspacePanel, 'stat'>;
    }
  ) {}

  /** Files whose name has every word of the query, those of the open chat's folders first. */
  async find(query: string, mode: ThreadMode, currentThreadId: string | null, limit = 8): Promise<FileHit[]> {
    const terms = plain(query).split(/\s+/).filter(Boolean);
    if (!terms.length) {
      return [];
    }

    const current = (await this.options.threads.list()).find((thread) => thread.id === currentThreadId);
    const allFolders = await this.folders(mode);
    const perFolder = await Promise.all(
      allFolders.map(async (folder) => {
        const isHere = !!current && (folder.projectId ? folder.projectId === current.projectId : folder.threadId === current.id);

        return this.matches(folder, terms, await this.filesIn(folder.dir), isHere);
      })
    );
    const byPath = new Map<string, Candidate>();
    // Two folders can hold the same file (one inside the other): the open chat's wins.
    for (const found of perFolder.flat()) {
      if (found.isHere || !byPath.has(found.absolutePath)) {
        byPath.set(found.absolutePath, found);
      }
    }

    const ranked = [...byPath.values()].sort((left, right) => Number(right.isHere) - Number(left.isHere) || left.rank - right.rank).slice(0, MAX_DATED);
    const dated = await Promise.all(ranked.map(async (found) => ({ found, at: await this.modifiedAt(found.absolutePath) })));

    return dated
      .sort((left, right) => Number(right.found.isHere) - Number(left.found.isHere) || left.found.rank - right.found.rank || right.at - left.at)
      .slice(0, limit)
      .map(({ found: { path, name, directory, projectId, threadId } }) => ({ path, name, directory, projectId, threadId }));
  }

  private matches(folder: Folder, terms: string[], files: string[], isHere: boolean): Candidate[] {
    return files.flatMap((file) => {
      const name = basename(file);
      const lowered = plain(name);
      if (!terms.every((term) => lowered.includes(term))) {
        return [];
      }

      const inside = dirname(file) === '.' ? '' : dirname(file);

      return [
        {
          path: folder.prefix ? join(folder.prefix, file) : file,
          name,
          directory: folder.label ? join(folder.label, inside) : inside,
          projectId: folder.projectId,
          threadId: folder.threadId,
          absolutePath: join(folder.dir, file),
          isHere,
          rank: rankOf(name, terms[0])
        }
      ];
    });
  }

  private async modifiedAt(path: string): Promise<number> {
    const found = await this.options.panel.stat(path);

    return found?.mtimeMs ?? 0;
  }

  private async folders(mode: ThreadMode): Promise<Folder[]> {
    const { projects, threads } = this.options;
    const ofProjects = (await projects.tree()).projects
      .filter((project) => project.mode === mode)
      .flatMap((project): Folder[] =>
        [
          { dir: projects.mainFolderOf(project), prefix: '', label: '', projectId: project.id, threadId: null },
          ...project.extraFolders.map((dir) => ({ dir, prefix: dir, label: basename(dir), projectId: project.id, threadId: null }))
        ].filter((folder) => projects.canUse(folder.dir, project.workspaceId))
      );
    // A code chat always works in a project's folder; only a work chat has one of its own.
    const ofChats =
      mode === 'work'
        ? (await threads.list())
            .filter((thread) => !thread.projectId && thread.mode === mode)
            .map((thread): Folder => ({ dir: projects.scratchFolderOf(thread.id), prefix: '', label: '', projectId: null, threadId: thread.id }))
        : [];

    const candidates = [...ofProjects, ...ofChats];
    const stats = await Promise.all(candidates.map((folder) => this.options.panel.stat(folder.dir)));

    return candidates.filter((_, i) => stats[i]?.isDirectory);
  }

  private filesIn(dir: string): Promise<string[]> {
    const kept = this.listed.get(dir);
    if (kept && Date.now() - kept.at < KEEP_MS) {
      return kept.files;
    }

    const files = this.options.search.files(dir, { limit: MAX_LISTED, maxLimit: MAX_LISTED }).then(
      (result) => result.files,
      // A folder that cannot be read must not stop the search of the others.
      () => []
    );
    this.listed.set(dir, { at: Date.now(), files });

    return files;
  }
}
