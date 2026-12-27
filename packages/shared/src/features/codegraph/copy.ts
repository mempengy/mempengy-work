export const copy = {
  title: 'CodeGraph',
  blurb: (name: string) => `Index your project into a code graph so ${name} can trace how code fits together.`,
  enableDetail:
    'Index your project into a code graph so the agent can answer "how does X work" and "what breaks if I change Y" in one step. Writes a .codegraph folder (ignored by git) into each project.',
  dirLabel: 'Index folder name',
  dirDetail: 'Plain folder name created inside each indexed project (defaults to .codegraph). Changing this requires a restart.',
  dirPlaceholder: '.codegraph',
  dirInvalid: 'Use a single folder name with no slashes or "..".',
  save: 'Save',
  restartNotice: 'Restart the app for the new CodeGraph folder name to take effect.',
  explore: ['Explored code graph for “{x}”', 'Exploring code graph for “{x}”']
} as const;
