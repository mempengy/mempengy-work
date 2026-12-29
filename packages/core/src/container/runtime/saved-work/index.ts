// Saved work of a user's projects (docs/spike-agent-in-container.md, "How saved work works"): saved after each run that changed something
// and before the container stops, restored when a chat first uses a project. What is kept is only replaced or cleared by a container
// that knows exactly which version it is (docs/container-contract.md, "Saved work").
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { currentCallSignal, runWithCallSignal } from '../../../call-signal';
import { gitExec } from '../../../git';
import { isWithin } from '../../../folder-access';
import { isRemoteGitUrl, withoutRemoteSignIn } from '../../../git-remote';
import { readJson, writeJson } from '../../../json-file';
import { CONTAINER_PATHS, type ContainerData, type SavedWork } from '../../protocol';
import { Refused, type ControlSession } from '../session';
import { restoreInto, type Restored } from './restore';
import { findRepositories } from './repositories';
import { SAVE_LIMITS, SaveRefused, takeSnapshot } from './snapshot';

export { SaveRefused } from './snapshot';

const CLONE_TIMEOUT_MS = 30 * 60_000;

/** The version of each folder's saved work that this disk holds: what was restored or saved here. */
type Versions = Record<string, string>;

interface Project {
  folder: string;
  /** What was last saved of each repository, so that nothing unchanged is sent again. */
  saved: Map<string, string>;
  /** Set until a project made without an address has one kept. */
  recordRemoteUrl?: (remoteUrl: string) => Promise<void>;
}

export interface ProjectCopy {
  projectId: string;
  folder: string;
  remoteUrl: string;
  /** Keeps the address a repository made here was pushed to. Left out for a project that has one. */
  recordRemoteUrl?: (remoteUrl: string) => Promise<void>;
}

const versionOf = (work: SavedWork) => work.files.part;
const hasFiles = (folder: string) => existsSync(folder) && readdirSync(folder).length > 0;

/** A project's folder being made ready, and the callers that still want it. */
type Progress = (phase: 'project' | 'restoring') => void;

interface Opening {
  listeners: Set<Progress>;
  phase?: 'project' | 'restoring';
  done: Promise<string[]>;
  controller: AbortController;
  waiting: number;
}

/** A caller with no signal never gives up. */
function waitFor(opening: Opening, signal: AbortSignal | undefined): void {
  opening.waiting++;
  signal?.addEventListener(
    'abort',
    () => {
      if (--opening.waiting === 0) {
        opening.controller.abort();
      }
    },
    { once: true }
  );
}

export class SavedWorkKeeper {
  private readonly projects = new Map<string, Project>();
  private readonly opening = new Map<string, Opening>();
  private readonly unsaved = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly session: ControlSession,
    private readonly controlData: ContainerData,
    /** The container's own folder for what is being saved or restored, and for what it knows of the versions. */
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

  private get versionsFile(): string {
    return join(this.scratch, 'versions.json');
  }

  private versionsOf(projectId: string): Versions {
    return readJson<Record<string, Versions>>(this.versionsFile, {})[projectId] ?? {};
  }

  private keepVersion(projectId: string, folder: string, version: string | null): void {
    const all = readJson<Record<string, Versions>>(this.versionsFile, {});
    const own = { ...all[projectId] };
    if (version === null) {
      delete own[folder];
    } else {
      own[folder] = version;
    }

    mkdirSync(this.scratch, { recursive: true });
    writeJson(this.versionsFile, { ...all, [projectId]: own });
  }

  /**
   * Makes a project's folder ready: cloned, with the saved work put back. Calls that arrive together share the work, which is given up
   * only when every one of them is. Returns what the person has to be told.
   */
  open(copy: ProjectCopy, onProgress: Progress = () => undefined): Promise<string[]> {
    let opening = this.opening.get(copy.projectId);
    if (!opening) {
      const controller = new AbortController();
      const listeners = new Set<Progress>();
      const done = runWithCallSignal(controller.signal, () => this.prepare(copy, (phase) => {
        opening!.phase = phase;
        listeners.forEach((listener) => listener(phase));
      }));
      opening = { done, controller, waiting: 0, listeners };
      this.opening.set(copy.projectId, opening);
      // A failed opening is not kept, so the next use tries again.
      done.catch(() => this.opening.delete(copy.projectId));
    }

    opening.listeners.add(onProgress);
    if (opening.phase) {
      onProgress(opening.phase);
    }
    waitFor(opening, currentCallSignal());

    return opening.done.finally(() => {
      opening!.listeners.delete(onProgress);
      opening!.phase = undefined;
    });
  }

  private async prepare(copy: ProjectCopy, onProgress: Progress): Promise<string[]> {
    const { projectId, folder, remoteUrl } = copy;
    const saved = await this.controlData.savedWork.list(projectId);
    const versions = this.versionsOf(projectId);
    const isRestored = saved.every((work) => versions[work.folder] === versionOf(work));
    const isCloned = existsSync(join(folder, '.git'));
    let told: string[] = [];
    // A project with no remote and nothing saved is a plain folder, and stays one.
    if (saved.length ? !isRestored : !isCloned && !!remoteUrl) {
      onProgress('project');
      told = await this.build(copy, saved, onProgress);
    }

    this.projects.set(projectId, { folder, saved: new Map(), recordRemoteUrl: copy.recordRemoteUrl });

    return told;
  }

  /**
   * Builds the folder beside its place, clone and saved work in one, and moves it there only when it is whole. What stood there and
   * is not what was saved is moved aside, never removed.
   */
  private async build({ projectId, folder, remoteUrl }: ProjectCopy, saved: SavedWork[], onProgress: Progress): Promise<string[]> {
    const isKept = saved.length > 0;
    if (!isKept && hasFiles(folder)) {
      throw new Error('The project folder holds files and is not a repository, so nothing was cloned into it.');
    }

    const staging = `${folder}.restoring`;
    rmSync(staging, { recursive: true, force: true });
    const told: string[] = [];
    const restored: { work: SavedWork; result: Restored }[] = [];
    let aside: string | undefined;
    try {
      mkdirSync(staging, { recursive: true });
      const root = saved.find((work) => work.folder === '.');
      if (remoteUrl || root) {
        await this.clone(remoteUrl || root!.remoteUrl, staging);
      }

      // Outer repositories first, so an inner one is not inside a folder that is still to be cloned into.
      if (saved.length) {
        onProgress('restoring');
      }
      for (const work of [...saved].sort((left, right) => left.folder.length - right.folder.length)) {
        restored.push({ work, result: await this.restore(projectId, staging, work) });
      }

      if (hasFiles(folder)) {
        aside = `${folder}.previous-${Date.now()}`;
        renameSync(folder, aside);
        told.push(`The project folder held files that are not the saved work; they were moved to ${aside}.`);
      }

      rmSync(folder, { recursive: true, force: true });
      mkdirSync(dirname(folder), { recursive: true });
      renameSync(staging, folder);
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      throw error;
    }

    try {
      for (const { work, result } of restored) {
        const notes = await result.addWorktrees(resolve(folder, work.folder));
        told.push(...(result.note ? [result.note] : []), ...notes);
      }
    } catch (error) {
      // Not whole, so not kept: the next use builds it again from what is saved.
      rmSync(folder, { recursive: true, force: true });
      if (aside) {
        renameSync(aside, folder);
      }

      throw error;
    }

    for (const work of saved) {
      this.keepVersion(projectId, work.folder, versionOf(work));
    }

    return told;
  }

  /** Clones into an empty folder; a repository that has no remote is made again. */
  private async clone(remoteUrl: string, folder: string): Promise<void> {
    mkdirSync(folder, { recursive: true });
    if (remoteUrl) {
      await gitExec(folder, ['clone', '-q', '--recurse-submodules', '--', remoteUrl, '.'], { timeoutMs: CLONE_TIMEOUT_MS });
    } else {
      await gitExec(folder, ['init', '-q']);
    }
  }

  private path(projectId: string, part: string): string {
    return `${CONTAINER_PATHS.savedWork}/${encodeURIComponent(projectId)}/${part}`;
  }

  private async download(projectId: string, part: string): Promise<Uint8Array> {
    const response = await this.session.request(this.path(projectId, part));

    return new Uint8Array(await response.arrayBuffer());
  }

  private async restore(projectId: string, root: string, work: SavedWork): Promise<Restored> {
    const folder = resolve(root, work.folder);
    if (!isWithin(folder, root)) {
      throw new Error('The saved work names a folder outside the project.');
    }

    // A submodule the clone brought is there already; so is a clone of the folder itself.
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
          failures.push(...(await this.save(projectId, signal)));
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

  /** Returns what is left out for good; what may work another time is thrown. */
  private async save(projectId: string, signal?: AbortSignal): Promise<string[]> {
    const project = this.projects.get(projectId)!;
    // A folder that is gone altogether says nothing about what it held.
    if (!existsSync(project.folder)) {
      return [];
    }

    const { repositories, notSaved } = findRepositories(project.folder, this.limits.folders);
    const kept = await this.controlData.savedWork.list(projectId);
    // One that the search did not reach is not gone: its saved work stays.
    const unreached = kept.map((work) => work.folder).filter((path) => !repositories.includes(path) && existsSync(join(project.folder, path, '.git')));
    const present = [...repositories, ...unreached];
    const failures: Error[] = [];
    for (const path of repositories) {
      try {
        await this.saveRepository(projectId, project, path, { nested: nestedIn(path, present), kept, signal });
      } catch (error) {
        // One repository that cannot be saved does not stop the others.
        failures.push(error as Error);
      }
    }

    for (const work of kept.filter((entry) => !present.includes(entry.folder))) {
      try {
        await this.clear(projectId, work.folder);
      } catch (error) {
        failures.push(error as Error);
      }
    }

    if (failures.length) {
      throw failures[0];
    }

    this.unsaved.delete(projectId);

    return notSaved;
  }

  private async clear(projectId: string, folder: string): Promise<void> {
    const version = this.versionsOf(projectId)[folder];
    if (!version) {
      throw new SaveRefused(`Work saved of ${folder} was not restored here, so it was not cleared.`);
    }

    await this.controlData.savedWork.clear(projectId, folder, version);
    this.keepVersion(projectId, folder, null);
  }

  private async saveRepository(
    projectId: string,
    project: Project,
    path: string,
    { nested, kept, signal }: { nested: string[]; kept: SavedWork[]; signal?: AbortSignal }
  ): Promise<void> {
    const snapshot = await takeSnapshot(join(project.folder, path), nested, join(this.scratch, `save-${randomUUID()}`), this.limits);
    const wasKept = kept.find((entry) => entry.folder === path);
    if (!snapshot) {
      if (wasKept) {
        await this.clear(projectId, path);
      }

      project.saved.delete(path);
      // With nothing left to save no commit carries the address, and without it the next container would have nothing to clone.
      if (path === '.') {
        await recordPushedRemote(project);
      }

      return;
    }

    try {
      const known = this.versionsOf(projectId)[path] ?? null;
      if (wasKept && versionOf(wasKept) === known && project.saved.get(path) === snapshot.fingerprint) {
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
      const work = { folder: path, remoteUrl: snapshot.remoteUrl, branch: branch ?? '', head: head ?? '', ...parts };
      await this.controlData.savedWork.commit(projectId, work, known);
      this.keepVersion(projectId, path, parts.files.part);
      project.saved.set(path, snapshot.fingerprint);
    } finally {
      snapshot.dispose();
    }
  }
}

/** Only an address that was pushed to, or cloned from, is worth keeping: the caller knows nothing is missing there. */
async function recordPushedRemote(project: Project): Promise<void> {
  if (!project.recordRemoteUrl) {
    return;
  }

  const read = await gitExec(project.folder, ['config', '--get', 'remote.origin.url'], { acceptExitCodes: [0, 1] });
  const remoteUrl = read.stdout.trim();
  if (isRemoteGitUrl(remoteUrl)) {
    await project.recordRemoteUrl(withoutRemoteSignIn(remoteUrl));
    project.recordRemoteUrl = undefined;
  }
}

/** The repositories inside this one, as paths from it. */
function nestedIn(path: string, all: string[]): string[] {
  const prefix = path === '.' ? '' : `${path}/`;

  return all.filter((other) => other !== path && other !== '.' && other.startsWith(prefix)).map((other) => other.slice(prefix.length));
}
