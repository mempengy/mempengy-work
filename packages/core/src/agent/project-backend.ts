import { CompositeBackend, type AnyBackendProtocol } from 'deepagents';

/** What the backends for the user's own folders can say beyond the standard operations. The app's own folders (spilled history, skills) cannot, and have nothing to say. */
interface Extras {
  checkFresh?: (path: string) => Promise<string | null>;
  stat?: (path: string) => Promise<{ size: number; isDirectory: boolean } | null>;
  currentVersion?: (path: string, thread: string) => Promise<string | null>;
}
type Mounted = AnyBackendProtocol & Extras;

/**
 * The project folder plus the app's own routes (spilled history, skills). The routes stay readable by their paths, but a listing of the
 * project does not show them: they are not part of the user's project, and the agent should not take them for folders it can work in.
 */
export class ProjectBackend extends CompositeBackend {
  private main: Mounted;
  private mounts: Record<string, Mounted>;

  constructor(main: Mounted, routes: Record<string, Mounted>) {
    super(main, routes);
    this.main = main;
    this.mounts = routes;
  }

  /** The backend that holds the path, and the path as it knows it, as the routing would. */
  private holderOf(path: string): { holder: Mounted; inner: string } {
    const prefix = Object.keys(this.mounts)
      .filter((route) => path.startsWith(route))
      .sort((first, second) => second.length - first.length)[0];

    return prefix ? { holder: this.mounts[prefix], inner: `/${path.slice(prefix.length)}` } : { holder: this.main, inner: path };
  }

  async checkFresh(path: string): Promise<string | null> {
    const { holder, inner } = this.holderOf(path);

    return holder.checkFresh ? holder.checkFresh(inner) : null;
  }

  async stat(path: string): Promise<{ size: number; isDirectory: boolean } | null> {
    const { holder, inner } = this.holderOf(path);

    return holder.stat ? holder.stat(inner) : null;
  }

  async currentVersion(path: string, thread: string): Promise<string | null> {
    const { holder, inner } = this.holderOf(path);

    return holder.currentVersion ? holder.currentVersion(inner, thread) : null;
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
