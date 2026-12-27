import { CompositeBackend, type AnyBackendProtocol } from 'deepagents';

/** A backend that can say whether a file changed since the chat last read it. The ones for the app's own folders cannot, and have nothing to say. */
type MaybeFresh = AnyBackendProtocol & { checkFresh?: (path: string) => Promise<string | null> };

/**
 * The project folder plus the app's own routes (spilled history, skills). The routes stay readable by their paths, but a listing of the
 * project does not show them: they are not part of the user's project, and the agent should not take them for folders it can work in.
 */
export class ProjectBackend extends CompositeBackend {
  private main: MaybeFresh;
  private mounts: Record<string, MaybeFresh>;

  constructor(main: MaybeFresh, routes: Record<string, MaybeFresh>) {
    super(main, routes);
    this.main = main;
    this.mounts = routes;
  }

  /** Asks the backend that holds the path, as the routing would. */
  async checkFresh(path: string): Promise<string | null> {
    const prefix = Object.keys(this.mounts)
      .filter((route) => path.startsWith(route))
      .sort((first, second) => second.length - first.length)[0];
    const holder = prefix ? this.mounts[prefix] : this.main;

    return holder.checkFresh ? holder.checkFresh(prefix ? `/${path.slice(prefix.length)}` : path) : null;
  }

  async ls(path: string) {
    const out = await super.ls(path);
    if (!out.files) {
      return out;
    }

    const routes = new Set(this.routePrefixes);

    return { ...out, files: out.files.filter((file) => !routes.has(file.path.endsWith('/') ? file.path : `${file.path}/`)) };
  }
}
