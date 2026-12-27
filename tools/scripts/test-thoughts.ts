import { reasoningOf } from '@mempengy/core/agent/messages';
import { streamSummaries, summaryText, SUMMARY_TAG } from '@mempengy/core/agent/summaries';
import { applyEvent, emptyState, fromItems, type Block } from '@mempengy/shared/transcript';
import type { AgentEvent } from '@mempengy/shared/events';
import type { ThreadItem } from '@mempengy/shared/ipc';

type ThoughtBlock = Extract<Block, { kind: 'thought' }>;
type CompactedBlock = Extract<Block, { kind: 'compacted' }>;

let bad = 0;
const ok = (isPassing: boolean, label: string) => (isPassing ? console.log('ok  ', label) : (bad++, console.log('FAIL', label)));

ok(reasoningOf({ additional_kwargs: { reasoning_content: 'hmm' }, content: '' }) === 'hmm', 'reasoning_content');
ok(
  reasoningOf({
    additional_kwargs: {},
    content: [
      { type: 'thinking', thinking: 'a' },
      { type: 'text', text: 'b' }
    ]
  }) === 'a',
  'thinking block'
);
ok(
  reasoningOf({ additional_kwargs: {}, content: [{ type: 'reasoning', summary: [{ type: 'summary_text', text: '**Checking**\nDetails' }] }] }) ===
    '**Checking**\nDetails',
  'reasoning summary block'
);
ok(reasoningOf({ additional_kwargs: {}, content: 'plain' }) === '', 'no reasoning');
ok(
  summaryText({ content: 'You are in the middle of a conversation.\n\n<summary>\nThe plan is X.\n</summary>' }) === 'The plan is X.',
  'summary text unwrapped'
);

// A model whose invoke is tagged nostream is turned into a stream, tagged so it can be shown.
type Chunk = { text: string; concat?: (this: Chunk, chunk: Chunk) => Chunk };
type FakeModel = {
  invoke: (input: string, options: { tags?: string[] }) => Promise<Chunk | string>;
  stream: (input: unknown, options: { tags: string[] }) => Promise<AsyncIterable<Chunk>>;
};
let seen: { tags: string[] } | undefined;
const fake: FakeModel = {
  invoke: async () => 'plain',
  stream: async (_i, options) => {
    seen = options;

    async function* streamChunks() {
      yield {
        concat(chunk: Chunk): Chunk {
          return { ...chunk, text: this.text + chunk.text, concat: this.concat };
        },
        text: 'Hel'
      };
      yield { text: 'lo' };
    }

    return streamChunks();
  }
};
const wrapped = streamSummaries(fake);
ok((await wrapped.invoke('x', {})) === 'plain', 'normal calls pass through');
const reply = await wrapped.invoke('x', { tags: ['nostream'] });
ok((reply as Chunk).text === 'Hello' && seen!.tags.includes(SUMMARY_TAG) && !seen!.tags.includes('nostream'), 'nostream call streams with the summary tag');

let state = emptyState();
state = applyEvent(state, { type: 'run_start', threadId: 't' });
state = applyEvent(state, { type: 'thought', ns: [], text: 'Let me ' });
state = applyEvent(state, { type: 'thought', ns: [], text: 'think.' });
let block = state.blocks[0] as ThoughtBlock;
ok(state.blocks.length === 1 && block.kind === 'thought' && block.text === 'Let me think.' && block.streaming, 'thought chunks join one streaming block');
state = applyEvent(state, { type: 'token', ns: [], text: 'Answer' });
block = state.blocks[0] as ThoughtBlock;
ok(block.streaming === false && state.blocks[1].kind === 'text', 'the answer closes the thought');
state = applyEvent(state, { type: 'token', ns: [], text: ' more' });
ok(state.blocks.length === 2 && (state.blocks[1] as Extract<Block, { kind: 'text' }>).text === 'Answer more', 'text keeps streaming into one block');
ok(applyEvent(emptyState(), { type: 'thought', ns: ['sub'], text: 'x' }).blocks.length === 0, 'subagent thoughts are not shown');

let live = emptyState();
live = applyEvent(live, { type: 'summary_token', text: 'The user ' });
live = applyEvent(live, { type: 'summary_token', text: 'wants X.' });
ok(
  live.compacting === true && !!(live.blocks[0] as CompactedBlock).streaming && (live.blocks[0] as CompactedBlock).summary === 'The user wants X.',
  'summary streams into one block'
);
live = applyEvent(live, { type: 'compacted', summary: 'The user wants X.' });
ok(live.compacting === false && live.blocks.length === 1 && (live.blocks[0] as CompactedBlock).streaming === false, 'compacted finishes the same block');
const c2 = applyEvent(emptyState(), { type: 'compacted', summary: 'S' });
ok(c2.blocks.length === 1 && (c2.blocks[0] as CompactedBlock).summary === 'S', 'a replayed compaction keeps its summary');
const replay = fromItems([
  { kind: 'event', event: { type: 'thought', ns: [], text: 'old thought' } as AgentEvent } as ThreadItem,
  { kind: 'event', event: { type: 'token', ns: [], text: 'hi' } as AgentEvent } as ThreadItem
]);
ok((replay.blocks[0] as ThoughtBlock).streaming === false, 'history shows thoughts collapsed');
console.log(bad ? `${bad} failed` : 'thoughts: all checks passed');
process.exit(bad ? 1 : 0);
