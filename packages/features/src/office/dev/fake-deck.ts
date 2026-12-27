import { buildDeck } from '@mempengy/shared/features/office/common/engine/pptx';

/** The deck the window shows for a `.pptx` when there is no app behind it (the dev preview). */
export async function fakeDeck(path: string): Promise<{ name: string; size: number; mtime: number; bytes: Uint8Array } | undefined> {
  if (!/\.pptx$/.test(path)) {
    return undefined;
  }

  const slides: Parameters<typeof buildDeck>[0]['slides'] = [
    { layout: 'title', title: 'Q3 Business Review', subtitle: 'Growth, risks and the plan for Q4' },
    {
      layout: 'bullets',
      title: 'Revenue grew 18% on strong renewals',
      subtitle: 'Q3 compared with Q2',
      bullets: [
        'Renewals up 22%, led by enterprise accounts',
        '  Three accounts expanded seats by more than 40%',
        'New logo sales were flat against plan',
        'Churn fell to 2.1%, the lowest in two years'
      ]
    },
    {
      layout: 'two_column',
      title: 'What went well and what did not',
      leftTitle: 'Wins',
      left: ['Launched the new tier on time', 'Support response time halved'],
      rightTitle: 'Risks',
      right: ['Hiring is behind plan', 'Pricing pressure in APAC']
    },
    {
      layout: 'table',
      title: 'APAC grew fastest but is the smallest region',
      rows: [
        ['Region', 'Revenue', 'Growth'],
        ['EMEA', '$4.2M', '12%'],
        ['Americas', '$6.8M', '15%'],
        ['APAC', '$3.1M', '24%']
      ]
    },
    {
      layout: 'chart',
      title: 'Revenue rose every month of the quarter',
      chart: { type: 'column', labels: ['Jul', 'Aug', 'Sep'], series: [{ name: 'Revenue ($M)', values: [4.1, 4.6, 5.4] }] }
    },
    {
      layout: 'chart',
      title: 'Enterprise is over half of revenue',
      chart: { type: 'doughnut', labels: ['Enterprise', 'Mid-market', 'SMB'], series: [{ name: 'Share', values: [54, 30, 16] }] }
    },
    { layout: 'quote', quote: 'The new tier paid for itself in the first month.', attribution: 'VP Operations, a customer' },
    { layout: 'closing', title: 'Thank you', subtitle: 'Questions?' }
  ];
  const bytes = new Uint8Array((await buildDeck({ theme: 'clean', slides }, 'arraybuffer')) as unknown as ArrayBuffer);

  return { name: path, size: bytes.length, mtime: 1, bytes };
}
