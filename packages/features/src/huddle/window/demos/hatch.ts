import type { AgentEvent } from '@mempengy/shared/feature-api/shared';

/** Events with the pause before each, in ms. */
type Steps = [number, AgentEvent][];

/** Three experts are hatched in one message, each call written for a while before it starts, and one search is slow enough to say so. */
export function playHatch(threadId: string): Steps {
  // A second play in the same chat makes calls of its own.
  const run = Date.now();
  const thought = (text: string): [number, AgentEvent] => [400, { type: 'thought', ns: [], text }];
  const experts = ['Security Reviewer', 'Pricing Analyst', 'Legal Counsel'].map((name, i) => ({
    id: `ht${i}-${run}`,
    name: 'huddle_hatch',
    args: { name, short: 'One narrow area' }
  }));
  const drafted = experts.flatMap(({ name, args }, index): Steps => [
    [300, { type: 'tool_draft', index, name, chars: 0 }],
    [1500, { type: 'tool_draft', index, name, chars: 240, subject: { name: args.name } }],
    [2500, { type: 'tool_draft', index, name, chars: 773, subject: { name: args.name } }]
  ]);
  const search = { id: `ht-search-${run}`, name: 'grep', args: { pattern: 'price' } };

  return [
    [200, { type: 'run_start', threadId }],
    thought('Which experts are there already? '),
    [1500, { type: 'thought_end', ns: [] }],
    [100, { type: 'tool_start', ns: [], call: { id: `ht-list-${run}`, name: 'huddle_experts', args: {} } }],
    [400, { type: 'tool_end', ns: [], id: `ht-list-${run}`, name: 'huddle_experts', output: 'No hatched experts.' }],
    thought('None fits, so this needs security, pricing and legal experts. '),
    [2000, { type: 'thought_end', ns: [] }],
    ...drafted,
    ...experts.map((call): Steps[number] => [50, { type: 'tool_start', ns: [], call }]),
    ...experts.map(({ id, name }): Steps[number] => [200, { type: 'tool_end', ns: [], id, name, output: 'Hatched.' }]),
    [200, { type: 'tool_start', ns: [], call: search }],
    [6500, { type: 'tool_end', ns: [], id: search.id, name: search.name, output: 'pricing.md:3' }],
    [400, { type: 'token', ns: [], text: 'All three experts are ready.' }],
    [200, { type: 'run_end', threadId, reason: 'done' }]
  ];
}
