import { copy } from '@mempengy/shared/features/code-review/copy';

/** What went wrong with a repository, in words for a person rather than git's own: what happened and what to do next. */
export function friendlyGitError(message: string, folderName: string): string {
  if (/not a git repository/i.test(message)) {
    return copy.errors.notGitRepo(folderName);
  }

  if (/permission denied|EACCES|operation not permitted/i.test(message)) {
    return copy.errors.cannotReadFolder(folderName);
  }

  if (/ENOENT|no such file or directory/i.test(message)) {
    return copy.errors.folderMissing(folderName);
  }

  if (/unknown revision|bad revision|invalid git revision|ambiguous argument|not a valid object/i.test(message)) {
    return copy.errors.unknownRevision;
  }

  return copy.errors.gitFailed;
}
