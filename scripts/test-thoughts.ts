import { reasoningOf } from '../src/main/agent/messages'
import { streamSummaries, summaryText, SUMMARY_TAG } from '../src/main/agent/summaries'
import { applyEvent, emptyState, fromItems, thoughtSummary } from '../src/shared/transcript'
let bad = 0
const ok = (c: boolean, m: string) => (c ? console.log('ok  ', m) : (bad++, console.log('FAIL', m)))

ok(reasoningOf({ additional_kwargs: { reasoning_content: 'hmm' }, content: '' }) === 'hmm', 'reasoning_content')
ok(reasoningOf({ additional_kwargs: {}, content: [{ type: 'thinking', thinking: 'a' }, { type: 'text', text: 'b' }] }) === 'a', 'thinking block')
ok(reasoningOf({ additional_kwargs: {}, content: [{ type: 'reasoning', summary: [{ type: 'summary_text', text: '**Checking**\nDetails' }] }] }) === '**Checking**\nDetails', 'reasoning summary block')
ok(reasoningOf({ additional_kwargs: {}, content: 'plain' }) === '', 'no reasoning')
ok(thoughtSummary('**Checking files**\n\nLet me look.') === 'Checking files', 'thought summary heading')
ok(thoughtSummary('**First step**\nSome text\n\n**Second step:**\nMore text') === 'Second step', 'latest thought summary heading wins')
ok(thoughtSummary('Just plain reasoning without a heading.') === undefined, 'plain reasoning has no summary')
ok(thoughtSummary('Here is **one** and **two** inline.') === undefined, 'inline bold spans are not a summary heading')
ok(summaryText({ content: 'You are in the middle of a conversation.\n\n<summary>\nThe plan is X.\n</summary>' }) === 'The plan is X.', 'summary text unwrapped')

// A model whose invoke is tagged nostream is turned into a stream, tagged so it can be shown.
let seen: any
const fake: any = {
  invoke: async () => 'plain',
  stream: async (_i: unknown, o: any) => {
    seen = o
    async function* g() {
      yield { concat(x: any) { return { ...x, text: this.text + x.text, concat: this.concat } }, text: 'Hel' }
      yield { text: 'lo' }
    }
    return g()
  }
}
const w = streamSummaries(fake)
ok((await w.invoke('x', {})) === 'plain', 'normal calls pass through')
const r = await w.invoke('x', { tags: ['nostream'] })
ok(r.text === 'Hello' && seen.tags.includes(SUMMARY_TAG) && !seen.tags.includes('nostream'), 'nostream call streams with the summary tag')

let s = emptyState()
s = applyEvent(s, { type: 'run_start', threadId: 't' })
s = applyEvent(s, { type: 'thought', ns: [], text: 'Let me ' })
s = applyEvent(s, { type: 'thought', ns: [], text: 'think.' })
let b: any = s.blocks[0]
ok(s.blocks.length === 1 && b.kind === 'thought' && b.text === 'Let me think.' && b.streaming, 'thought chunks join one streaming block')
s = applyEvent(s, { type: 'token', ns: [], text: 'Answer' })
b = s.blocks[0]
ok(b.streaming === false && s.blocks[1].kind === 'text', 'the answer closes the thought')
s = applyEvent(s, { type: 'token', ns: [], text: ' more' })
ok(s.blocks.length === 2 && (s.blocks[1] as any).text === 'Answer more', 'text keeps streaming into one block')
ok(applyEvent(emptyState(), { type: 'thought', ns: ['sub'], text: 'x' }).blocks.length === 0, 'subagent thoughts are not shown')

let c = emptyState()
c = applyEvent(c, { type: 'summary_token', text: 'The user ' })
c = applyEvent(c, { type: 'summary_token', text: 'wants X.' })
ok(c.compacting === true && (c.blocks[0] as any).streaming && (c.blocks[0] as any).summary === 'The user wants X.', 'summary streams into one block')
c = applyEvent(c, { type: 'compacted', summary: 'The user wants X.' })
ok(c.compacting === false && c.blocks.length === 1 && (c.blocks[0] as any).streaming === false, 'compacted finishes the same block')
const c2 = applyEvent(emptyState(), { type: 'compacted', summary: 'S' })
ok(c2.blocks.length === 1 && (c2.blocks[0] as any).summary === 'S', 'a replayed compaction keeps its summary')
const replay = fromItems([{ kind: 'event', event: { type: 'thought', ns: [], text: 'old thought' } as any, } as any, { kind: 'event', event: { type: 'token', ns: [], text: 'hi' } as any }])
ok((replay.blocks[0] as any).streaming === false, 'history shows thoughts collapsed')
console.log(bad ? `${bad} failed` : 'thoughts: all checks passed')
process.exit(bad ? 1 : 0)
