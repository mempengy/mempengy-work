export const copy = {
  status: ['Checked for changed files', 'Checking for changed files'],
  diff: ['Looked at the changes', 'Looking at the changes'],
  log: ['Looked at the commit history', 'Looking at the commit history'],
  show: ['Looked at a commit', 'Looking at a commit'],
  blame: ['Checked who last changed {x}', 'Checking who last changed {x}'],
  unnamedFile: 'a file',
  add: ['Staged changes', 'Staging changes'],
  commit: ['Committed changes', 'Committing changes'],
  switch: ['Switched to the branch {x}', 'Switching to the branch {x}']
} as const;
