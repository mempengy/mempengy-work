import { formatAnswers } from '../src/main/agent/tools/ask-tools';
import { applyEvent, emptyState, fromItems } from '../src/shared/transcript';

let bad = 0;
const ok = (c: boolean, m: string) => (c ? console.log('ok  ', m) : (bad++, console.log('FAIL', m)));
const q = [{ header: 'Tone', question: 'Which tone?', multiSelect: false, options: [{ label: 'Warm' }, { label: 'Formal' }] }];
ok(formatAnswers([{ question: 'Which tone?', selected: ['Warm'] }]).includes('Which tone? → Warm'), 'answer text for the model');
ok(formatAnswers([{ question: 'Q', selected: [], text: 'Playful' }]).includes('(own words) Playful'), 'own words');
ok(formatAnswers(null).includes('skipped'), 'skipped text');

let s = emptyState();
s = applyEvent(s, { type: 'run_start', threadId: 't' });
s = applyEvent(s, { type: 'tool_start', ns: [], call: { id: 'c1', name: 'ask_user', args: {} } });
ok(!s.blocks.some((b) => b.kind === 'tool'), 'ask_user has no tool row');
s = applyEvent(s, { type: 'ask', callId: 'c1', questions: q });
s = applyEvent(s, { type: 'run_end', threadId: 't', reason: 'interrupted' });
ok(s.status === 'approval' && s.blocks.some((b) => b.kind === 'ask' && b.status === 'pending'), 'paused with a pending question');
const items = [
  { kind: 'event' as const, event: { type: 'run_start', threadId: 't' } as any },
  { kind: 'event' as const, event: { type: 'ask', callId: 'c1', questions: q } as any },
  { kind: 'event' as const, event: { type: 'run_end', threadId: 't', reason: 'interrupted' } as any }
];
ok(
  fromItems(items).blocks.some((b) => b.kind === 'ask' && b.status === 'pending') && fromItems(items).status === 'approval',
  'pending question survives a restart'
);
s = applyEvent(s, { type: 'answered', callId: 'c1', answers: [{ question: 'Which tone?', selected: ['Warm'] }] });
const a = s.blocks.find((b) => b.kind === 'ask') as any;
ok(a.status === 'answered' && s.status === 'running', 'answered resumes');
const k = applyEvent(applyEvent(emptyState(), { type: 'ask', callId: 'c2', questions: q }), { type: 'answered', callId: 'c2', answers: null });
ok((k.blocks[0] as any).status === 'skipped', 'skipped');
ok(formatAnswers([{ question: 'Name?', selected: [], text: 'Acme Cloud' }]).includes('Name? → (own words) Acme Cloud'), 'open question answer');
console.log(bad ? `${bad} failed` : 'ask: all checks passed');
process.exit(bad ? 1 : 0);
