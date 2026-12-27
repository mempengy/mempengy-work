/**
 * Files whose contents later run as commands or hold secrets. Writing them is not harmless even though they sit inside the workspace,
 * so "edits" mode asks first, and `.git` is never writable by the file tools.
 */

const norm = (path: string) =>
  path
    .replace(/\\/g, '/')
    .replace(/^\.?\/+/, '')
    .replace(/\/{2,}/g, '/');

/** Inside .git: hooks and config there run code the next time git is used. */
export const inGitDir = (path: string): boolean => /(^|\/)\.git(\/|$)/.test(norm(path));

const SENSITIVE: RegExp[] = [
  /(^|\/)\.env(\..*)?$/, // secrets
  /(^|\/)\.pengy\//, // run_checks reads its commands from here
  /(^|\/)\.github\/workflows\//, // CI runs these with the repo's secrets
  /(^|\/)\.husky\//, // git hooks
  /(^|\/)\.claude\//,
  /(^|\/)\.vscode\/(tasks|launch|settings)\.json$/,
  /(^|\/)\.mcp\.json$/,
  /(^|\/)(package|composer)\.json$/, // lifecycle scripts
  /(^|\/)(Makefile|Dockerfile|justfile)$/,
  /(^|\/)\.(bashrc|zshrc|profile|npmrc|yarnrc|netrc)$/,
  /(^|\/)(id_rsa|id_ed25519)(\.pub)?$/
];

/** A path the user should look at before it is written. */
export const sensitivePath = (path: unknown): boolean => typeof path === 'string' && (inGitDir(path) || SENSITIVE.some((re) => re.test(norm(path))));
