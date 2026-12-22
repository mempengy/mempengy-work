export const copy = {
  title: 'CodeGraph',
  blurb: (name: string) => `Index your project into a code graph so ${name} can trace how code fits together.`,
  enable: 'Enable CodeGraph',
  enableDetail:
    'Index your project into a code graph so the agent can answer "how does X work" and "what breaks if I change Y" in one step. Writes a .codegraph folder (ignored by git) into each project.',
  explore: ['Explored code graph for “{x}”', 'Exploring code graph for “{x}”']
} as const;
