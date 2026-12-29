// Saved work of a user's projects (docs/spike-agent-in-container.md, "How saved work works"): saved after each run that changed something
// and before the container stops, restored when a chat first uses a project.
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { gitExec } from '../../../git';
import { isWithin } from '../../../folder-access';
import { CONTAINER_PATHS, type ContainerData, type SavedWork } from '../../protocol';
import { Refused, type ControlSession } from '../session';
import { restoreInto } from './restore';
import { findRepositories, SAVE_LIMITS, SaveRefused, takeSnapshot } from './snapshot';

export { SaveRefused } from './snapshot';

const CLONE_TIMEOUT_MS = 30 * 60_000;

interface Project {
  folder: string;
  /** What was last saved of each repository, so that nothing unchanged is sent again. */
  saved: Map<string, string>;
}

export interface ProjectCopy {
  projectId: string;
  folder: string;
  remoteUrl: string;
}

export class SavedWorkKeeper {
  private readonly projects = new Map<string, Project>();
  private readonly opening = new Map<string, Promise<string[]>>();
  private readonly unsaved = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly session: ControlSession,
    private readonly controlData: ContainerData,
    /** The container's own folder for what is being saved or restored. */
    private readonly scratch: string,
    private readonly limits = SAVE_LIMITS
  ) {}

  /** The projects whose work is not saved yet. */
  get unsavedProjects(): string[] {
    return [...this.unsaved];
  }

  markUnsaved(projectId: string): void {
    if (this.projects.has(projectId)) {
      this.unsaved.add(projectId);
    }
  }

  /**
   * Makes a project's folder ready: cloned, with the saved work put back. Calls that arrive together share the work. Returns what the
   * person has to be told.
   */
  open(copy: ProjectCopy, onStart: () => void = () => undefined): Promise<string[]> {
    let opening = this.opening.get(copy.projectId);
    if (!opening) {
      opening = this.prepare(copy, onStart);
      this.opening.set(copy.projectId, opening);
      // A failed opening is not kept, so the next use tries again.
      opening.catch(() => this.opening.delete(copy.projectId));
    }

    return opening;
  }

  private async prepare({ projectId, folder, remoteUrl }: ProjectCopy, onStart: () => void): Promise<string[]> {
    const saved = await this.controlData.savedWork.list(projectId);
    const isCloned = existsSync(join(folder, '.git'));
    const told: string[] = [];
    // A project with no remote and nothing saved is a plain folder, and stays one.
    if (!isCloned && (remoteUrl || saved.length)) {
      onStart();
      await this.clone(remoteUrl, folder);
      // Outer repositories first, so an inner one is not inside a folder that is still to be cloned into.
      for (const work of [...saved].sort((left, right) => left.folder.length - right.folder.length)) {
        const note = await this.restore(projectId, folder, work);
        if (note) {
          told.push(note);
        }
      }
    }

    this.projects.set(projectId, { folder, saved: new Map() });

    return told;
  }

  /** Clones beside the folder and moves it into place, so that a clone that was cut off is never taken for a whole one. */
  private async clone(remoteUrl: string, folder: string): Promise<void> {
    if (existsSync(folder) && readdirSync(folder).length) {
      throw new Error('The project folder holds files and is not a repository, so nothing was cloned into it.');
    }

    const partial = `${folder}.cloning`;
    rmSync(partial, { recursive: true, force: true });
    mkdirSync(partial, { recursive: true });
    try {
      if (remoteUrl) {
        await gitExec(partial, ['clone', '-q', '--recurse-submodules', '--', remoteUrl, '.'], { timeoutMs: CLONE_TIMEOUT_MS });
      } else {
        await gitExec(partial, ['init', '-q']);
      }
    } catch (error) {
      rmSync(partial, { recursive: true, force: true });
      throw error;
    }

    rmSync(folder, { recursive: true, force: true });
    renameSync(partial, folder);
  }

  private path(projectId: string, part: string): string {
    return `${CONTAINER_PATHS.savedWork}/${encodeURIComponent(projectId)}/${part}`;
  }

  private async download(projectId: string, part: string): Promise<Uint8Array> {
    const response = await this.session.request(this.path(projectId, part));

    return new Uint8Array(await response.arrayBuffer());
  }

  private async restore(projectId: string, root: string, work: SavedWork): Promise<string | undefined> {
    const folder = resolve(root, work.folder);
    if (!isWithin(folder, root)) {
      throw new Error('The saved work names a folder outside the project.');
    }

    if (!existsSync(join(folder, '.git'))) {
      await this.clone(work.remoteUrl, folder);
    }

    mkdirSync(this.scratch, { recursive: true });
    const bundle = join(this.scratch, `restore-${randomUUID()}.bundle`);
    try {
      writeFileSync(bundle, await this.download(projectId, work.bundle.part));

      return await restoreInto(folder, bundle, await this.download(projectId, work.files.part));
    } finally {
      rmSync(bundle, { force: true });
    }
  }

  /** Saves every project in use. Returns what could not be saved, in words for the person. */
  saveAll(signal?: AbortSignal): Promise<string[]> {
    const next = this.queue.then(async () => {
      const failures: string[] = [];
      for (const projectId of this.projects.keys()) {
        try {
          await this.save(projectId, signal);
        } catch (error) {
          this.unsaved.add(projectId);
          failures.push((error as Error).message);
        }
      }

      return failures;
    });
    this.queue = next.catch(() => undefined);

    return next;
  }

  private async save(projectId: string, signal?: AbortSignal): Promise<void> {
    const project = this.projects.get(projectId)!;
    const repositories = findRepositories(project.folder);
    const kept = await this.controlData.savedWork.list(projectId);
    const failures: Error[] = [];
    for (const path of repositories) {
      try {
        await this.saveRepository(projectId, project, path, { nested: nestedIn(path, repositories), kept, signal });
      } catch (error) {
        // One repository that cannot be saved does not stop the others.
        failures.push(error as Error);
      }
    }

    for (const work of kept.filter((entry) => !repositories.includes(entry.folder))) {
      await this.controlData.savedWork.clear(projectId, work.folder);
    }

    if (failures.length) {
      throw failures[0];
    }

    this.unsaved.delete(projectId);
  }

  private async saveRepository(
    projectId: string,
    project: Project,
    path: string,
    { nested, kept, signal }: { nested: string[]; kept: SavedWork[]; signal?: AbortSignal }
  ): Promise<void> {
    const snapshot = await takeSnapshot(join(project.folder, path), nested, join(this.scratch, `save-${randomUUID()}`), this.limits);
    const wasKept = kept.some((entry) => entry.folder === path);
    if (!snapshot) {
      if (wasKept) {
        await this.controlData.savedWork.clear(projectId, path);
      }

      project.saved.delete(path);

      return;
    }

    try {
      if (wasKept && project.saved.get(path) === snapshot.fingerprint) {
        return;
      }

      const { bundle, files } = await snapshot.write();
      const name = randomUUID();
      const parts = { bundle: { part: `${name}.bundle`, bytes: bundle.length }, files: { part: `${name}.zip`, bytes: files.length } };
      try {
        await this.session.request(this.path(projectId, parts.bundle.part), { method: 'PUT', body: bundle, signal });
        await this.session.request(this.path(projectId, parts.files.part), { method: 'PUT', body: files, signal });
      } catch (error) {
        if (error instanceof Refused && error.code === 'over_limit') {
          throw new SaveRefused(`The unsaved work was not saved: ${error.message}`);
        }

        throw error;
      }

      const { branch, head } = snapshot.manifest;
      await this.controlData.savedWork.commit(projectId, {
        folder: path,
        remoteUrl: snapshot.remoteUrl,
        branch: branch ?? '',
        head: head ?? '',
        ...parts
      });
      project.saved.set(path, snapshot.fingerprint);
    } finally {
      snapshot.dispose();
    }
  }
}

/** The repositories inside this one, as paths from it. */
function nestedIn(path: string, all: string[]): string[] {
  const prefix = path === '.' ? '' : `${path}/`;

  return all.filter((other) => other !== path && other !== '.' && other.startsWith(prefix)).map((other) => other.slice(prefix.length));
}
