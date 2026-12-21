/**
 * Measures the code agent on real models.
 *
 *   npx tsx evals/code/cli.ts run --model anthropic:claude-sonnet-5-5 [--model openai:gpt-5] [--task fix-off-by-one] [--reps 3] [--keep]
 *   npx tsx evals/code/cli.ts report evals/results/a.jsonl [evals/results/b.jsonl ...]
 *   npx tsx evals/code/cli.ts list
 *
 * Keys come from the environment (ANTHROPIC_API_KEY, OPENAI_API_KEY, GOOGLE_API_KEY, OPENROUTER_API_KEY); ollama needs none.
 * Every run is appended to evals/results/<time>.jsonl, so two runs (before and after a change) can be put side by side with `report`.
 * Runs cost money: start with one model, one task, one rep.
 */
import { readFileSync, appendFileSync, mkdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { initChatModel } from 'langchain/chat_models/universal'
import { runTask, type RunResult } from './run'
import { summarize } from './report'
import { TASKS } from './tasks'

const here = import.meta.dirname
const ENV_KEY: Record<string, string> = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', google: 'GOOGLE_API_KEY', openrouter: 'OPENROUTER_API_KEY' }

async function resolveModel(id: string) {
  const i = id.indexOf(':')
  const provider = id.slice(0, i)
  const model = id.slice(i + 1)
  const key = ENV_KEY[provider]
  if (key && !process.env[key]) throw new Error(`Set ${key} to run ${id}.`)
  if (provider === 'anthropic') return initChatModel(model, { modelProvider: 'anthropic' })
  if (provider === 'openai') return initChatModel(model, { modelProvider: 'openai' })
  if (provider === 'google') return initChatModel(model, { modelProvider: 'google-genai' })
  if (provider === 'openrouter') return initChatModel(model, { modelProvider: 'openai', apiKey: process.env.OPENROUTER_API_KEY, configuration: { baseURL: 'https://openrouter.ai/api/v1' } })
  if (provider === 'ollama') return initChatModel(model, { modelProvider: 'ollama' })
  throw new Error(`Unknown provider in "${id}" (anthropic, openai, google, openrouter, ollama).`)
}

function flags(argv: string[]) {
  const f: Record<string, string[]> = {}
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue
    const name = argv[i].slice(2)
    const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true'
    ;(f[name] ??= []).push(v)
  }
  return f
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2)
  if (cmd === 'list') {
    for (const t of TASKS) console.log(`${t.id.padEnd(28)} ${t.about}`)
    return
  }
  if (cmd === 'report') {
    const files = rest.filter((a) => !a.startsWith('--'))
    if (!files.length) throw new Error('Give one or more result files.')
    // Several files: keep them apart by tagging each model with its file, so two runs of one model are two rows.
    const tag = (f: string) => (files.length > 1 ? `@${basename(f, '.jsonl')}` : '')
    console.log(summarize(files.flatMap((f) => readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { const r = JSON.parse(l) as RunResult; return { ...r, model: r.model + tag(f) } }))))
    return
  }
  if (cmd !== 'run') {
    console.log('Usage: cli.ts run --model <provider:model> [--task <id>] [--reps N] [--keep] | report <files> | list')
    process.exit(2)
  }
  const f = flags(rest)
  const models = f.model ?? []
  if (!models.length) throw new Error('Give at least one --model, like anthropic:claude-sonnet-5-5.')
  const want = f.task
  const tasks = want ? TASKS.filter((t) => want.includes(t.id)) : TASKS
  if (!tasks.length) throw new Error(`No such task. Known: ${TASKS.map((t) => t.id).join(', ')}`)
  const reps = Number(f.reps?.[0] ?? 1)
  mkdirSync(join(here, '..', 'results'), { recursive: true })
  const file = join(here, '..', 'results', `${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`)
  const all: RunResult[] = []
  for (const model of models) {
    for (const task of tasks) {
      for (let rep = 0; rep < reps; rep++) {
        const r = await runTask(task, { model, rep, resolveModel, keep: f.keep?.[0] === 'true' })
        all.push(r)
        appendFileSync(file, JSON.stringify(r) + '\n')
        console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${task.id}  ${model} #${rep}  ${r.seconds}s  ${r.modelCalls} calls  ${r.inputTokens}+${r.outputTokens} tokens  ${r.ended}${r.pass ? '' : '  ' + (r.error ?? r.detail).replace(/\s+/g, ' ').slice(0, 120)}`)
      }
    }
  }
  console.log('\n' + summarize(all) + `\n\nSaved to ${file}`)
  process.exit(0)
}

main().catch((e) => {
  console.error(String(e?.message ?? e))
  process.exit(1)
})
