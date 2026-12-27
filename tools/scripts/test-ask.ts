import { formatAnswers } from '@mempengy/core/agent/tools/ask-tools';
import { applyEvent, emptyState, fromItems, type Block } from '@mempengy/shared/transcript';
import type { ThreadItem } from '@mempengy/shared/ipc';

type AskBlock = Extract<Block, { kind: 'ask' }>;

let bad = 0;
const ok = (isPassing: boolean, label: string) => (isPassing ? console.log('ok  ', label) : (bad++, console.log('FAIL', label)));
const questions = [{ header: 'Tone', question: 'Which tone?', multiSelect: false, options: [{ label: 'Warm' }, { label: 'Formal' }] }];
ok(formatAnswers([{ question: 'Which tone?', selected: ['Warm'] }]).includes('Which tone? → Warm'), 'answer text for the model');
ok(formatAnswers([{ question: 'Q', selected: [], text: 'Playful' }]).includes('(own words) Playful'), 'own words');
ok(formatAnswers(null).includes('skipped'), 'skipped text');

let state = emptyState();
state = applyEvent(state, { type: 'run_start', threadId: 't' });
state = applyEvent(state, { type: 'tool_start', ns: [], call: { id: 'c1', name: 'ask_user', args: {} } });
ok(!state.blocks.some((block) => block.kind === 'tool'), 'ask_user has no tool row');
state = applyEvent(state, { type: 'ask', callId: 'c1', questions });
state = applyEvent(state, { type: 'run_end', threadId: 't', reason: 'interrupted' });
ok(state.status === 'approval' && state.blocks.some((block) => block.kind === 'ask' && block.status === 'pending'), 'paused with a pending question');
const items = [
  { kind: 'event', event: { type: 'run_start', threadId: 't' } } as ThreadItem,
  { kind: 'event', event: { type: 'ask', callId: 'c1', questions } } as ThreadItem,
  { kind: 'event', event: { type: 'run_end', threadId: 't', reason: 'interrupted' } } as ThreadItem
];
ok(
  fromItems(items).blocks.some((block) => block.kind === 'ask' && block.status === 'pending') && fromItems(items).status === 'approval',
  'pending question survives a restart'
);
state = applyEvent(state, { type: 'answered', callId: 'c1', answers: [{ question: 'Which tone?', selected: ['Warm'] }] });
const askBlock = state.blocks.find((block) => block.kind === 'ask') as AskBlock;
ok(askBlock.status === 'answered' && state.status === 'running', 'answered resumes');
const answered = applyEvent(applyEvent(emptyState(), { type: 'ask', callId: 'c2', questions }), { type: 'answered', callId: 'c2', answers: null });
ok((answered.blocks[0] as AskBlock).status === 'skipped', 'skipped');
ok(formatAnswers([{ question: 'Name?', selected: [], text: 'Acme Cloud' }]).includes('Name? → (own words) Acme Cloud'), 'open question answer');
console.log(bad ? `${bad} failed` : 'ask: all checks passed');
process.exit(bad ? 1 : 0);
