import { contextLimit, summarizationFor, MIN_LIMIT } from '../src/main/agent/context'
import { applyEvent as apply, emptyState as init } from '../src/renderer/src/transcript'
let bad = 0
const ok = (c: boolean, m: string) => (c ? console.log('ok  ', m) : (bad++, console.log('FAIL', m)))
ok(contextLimit('anthropic:claude-sonnet-4') === 200_000, 'claude family')
ok(contextLimit('opencode-go:glm-5.3-flash') === 128_000, 'glm family')
ok(contextLimit('ollama:llama3') === 32_000, 'ollama is capped')
ok(contextLimit('openrouter:unknown-thing') === 128_000, 'unknown gets default')
ok(contextLimit('x:y', { 'x:y': 50_000 }) === 50_000, 'override wins')
ok(contextLimit('x:y', { 'x:y': 1000 }) === MIN_LIMIT, 'override floor')
const c = summarizationFor(100_000)
ok(c.trigger[0].value === 75_000 && c.keep.value === 10_000, 'trigger 75%, keep 10%')
c.forced.value = 1
ok((c.trigger[0] as any).value === 1, 'forced edits the live trigger')
ok(c.keepNow === c.keep && c.keepNormal === 10_000, 'keep can be lowered and restored')
let s = init()
s = apply(s, { type: 'usage', input: 5000, limit: 8000 } as any)
s = apply(s, { type: 'compacted' } as any)
ok(s.usage?.input === 5000 && s.blocks.some((b) => b.kind === 'compacted'), 'transcript keeps usage and marker')
console.log(bad ? `${bad} failed` : 'context: all checks passed')
process.exit(bad ? 1 : 0)
