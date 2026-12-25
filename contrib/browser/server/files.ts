/**
 * Shows a chat's own files in its browser tabs without `file://`, which would let a page reach the whole disk. A folder is served
 * under `pengy-file://<token>/`: the token is random and stands for one chat's folder, and every request is checked again.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { copy } from '../../../src/themes/active';
import { sensitivePath } from '../../../src/shared/sensitive-paths';
import { inWorkspace } from '../../../src/main/agent/workspace-path';
import { CONTENT_TYPES } from '../../../src/main/shown';
import type { BrowserAccess } from './access';
import { FILE_SCHEME } from '../../../src/main/browser/file-scheme';

const isInside = (path: string, folder: string) => path === folder || path.startsWith(folder + sep);

const canonical = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

interface Folder {
  threadId: string;
  root: string;
}

export class BrowserFiles {
  private folders = new Map<string, Folder>(); // token -> what it serves

  constructor(private access: BrowserAccess) {}

  /**
   * The address that shows the file `raw` names (a path, or a `file://` URL), or null when it is not naming a file. Throws for a
   * file the chat may not open.
   */
  addressOf(threadId: string, raw: string): URL | null {
    if (raw.startsWith(`${FILE_SCHEME}:`)) {
      return this.ownAddress(threadId, raw);
    }

    const isFileUrl = /^file:/i.test(raw);
    const suffixAt = isFileUrl ? -1 : raw.search(/[?#]/);
    const path = suffixAt < 0 ? raw : raw.slice(0, suffixAt);
    const roots = this.access.rootsOf(threadId);
    const isPath = isFileUrl || /^(\/|\.\.?\/)/.test(raw) || (!!roots.length && !/^[a-z][a-z0-9+.-]*:/i.test(raw) && existsSync(join(roots[0], path)));
    if (!isPath) {
      return null;
    }

    const parsed = isFileUrl ? new URL(raw) : null;
    const { root, name } = this.locate(roots, parsed ? fileURLToPath(parsed) : path);
    const file = this.check(root, name);
    const url = new URL(`${FILE_SCHEME}://${this.tokenFor(threadId, root)}/`);
    // A folder is named with its slash, or its page's own links would resolve beside it.
    url.pathname = name.split(sep).map(encodeURIComponent).join('/') + (name && statSync(file).isDirectory() ? '/' : '');
    const typedSuffix = suffixAt < 0 ? '' : raw.slice(suffixAt);
    const suffix = parsed ? parsed.search + parsed.hash : typedSuffix;

    return new URL(url.toString() + suffix);
  }

  /** An address this class made, which only its own chat may go back to. */
  private ownAddress(threadId: string, raw: string): URL {
    const url = new URL(raw);
    if (this.folders.get(url.hostname)?.threadId !== threadId) {
      throw new Error(copy.system.browser.outsideFolders(raw));
    }

    return url;
  }

  /** What the address bar and the agent are shown in place of the token. Other addresses are returned as they are. */
  displayAddress(address: string): string {
    if (!address.startsWith(`${FILE_SCHEME}:`)) {
      return address;
    }

    const url = new URL(address);
    const folder = this.folders.get(url.hostname);

    return folder ? pathToFileURL(join(folder.root, decodeURIComponent(url.pathname))).toString() + url.search + url.hash : address;
  }

  respond(address: string): Response {
    try {
      const url = new URL(address);
      const folder = this.folders.get(url.hostname);
      if (!folder) {
        return new Response('Not found', { status: 404 });
      }

      let name = decodeURIComponent(url.pathname.slice(1));
      if (statSync(this.check(folder.root, name)).isDirectory()) {
        name = join(name, 'index.html');
      }

      const file = this.check(folder.root, name);

      return new Response(new Uint8Array(readFileSync(file)), {
        headers: {
          'content-type': CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff'
        }
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  }

  /** The folder a path is in, and the path within it. A leading slash that is in no folder means the main one, as the file tools take it. */
  private locate(roots: string[], path: string): { root: string; name: string } {
    if (isAbsolute(path)) {
      const root = roots.find((folder) => isInside(resolve(path), resolve(folder)));
      if (root) {
        return { root, name: relative(root, path) };
      }
    }

    const name = path.replace(/^\/+/, '');
    if (roots.length && existsSync(join(roots[0], name))) {
      return { root: roots[0], name: relative(roots[0], join(roots[0], name)) };
    }

    throw new Error(copy.system.browser.outsideFolders(path));
  }

  /** The real file for `name` in the folder. Throws when it is outside it, secret, or one the sandbox hides. */
  private check(root: string, name: string): string {
    const file = realpathSync(inWorkspace(root, name));
    const isDenied = this.access.deniedPaths.some((denied) => isInside(file, canonical(denied)));
    if (isDenied || sensitivePath(relative(realpathSync(root), file))) {
      throw new Error(copy.system.browser.refusedFile(name));
    }

    return file;
  }

  private tokenFor(threadId: string, root: string): string {
    for (const [token, folder] of this.folders) {
      if (folder.threadId === threadId && folder.root === root) {
        return token;
      }
    }

    const token = randomUUID();
    this.folders.set(token, { threadId, root });

    return token;
  }
}
