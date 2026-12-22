export const threads = [
  { id: 't1', title: 'Q4 market research brief', time: 'now', active: true, running: true },
  { id: 't2', title: 'Refactor auth middleware', time: '2h' },
  { id: 't3', title: 'Competitor pricing teardown', time: 'Yesterday' },
  { id: 't4', title: 'Draft launch announcement', time: 'Yesterday' },
  { id: 't5', title: 'Fix flaky payment tests', time: 'Mon' },
  { id: 't6', title: 'Onboarding email sequence', time: 'Dec 12' }
];

export const todos = [
  { text: 'Collect competitor pricing pages', status: 'done' },
  { text: 'Summarize findings per vendor', status: 'done' },
  { text: 'Draft the research brief artifact', status: 'active' },
  { text: 'Add pricing comparison chart', status: 'todo' },
  { text: 'Export to PDF', status: 'todo' }
] as const;

export const files = [
  { name: 'research/', dir: true },
  { name: 'pricing-notes.md', indent: 1, badge: 'M' },
  { name: 'vendors.csv', indent: 1 },
  { name: 'brief.artifact', indent: 0, badge: 'A' },
  { name: 'scripts/', dir: true },
  { name: 'scrape.py', indent: 1, badge: 'A' }
];
