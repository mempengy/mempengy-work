import { CompositeBackend } from 'deepagents';

/**
 * The project folder plus the app's own routes (spilled history, skills). The routes stay readable by their paths, but a listing of the
 * project does not show them: they are not part of the user's project, and the agent should not take them for folders it can work in.
 */
export class ProjectBackend extends CompositeBackend {
  async ls(path: string) {
    const out = await super.ls(path);
    if (!out.files) {
      return out;
    }

    const routes = new Set(this.routePrefixes);

    return { ...out, files: out.files.filter((file) => !routes.has(file.path.endsWith('/') ? file.path : `${file.path}/`)) };
  }
}
