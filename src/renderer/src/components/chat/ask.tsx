import { Check, ChevronLeft, ChevronRight, CircleHelp } from 'lucide-preact'
import { useRef, useState } from 'preact/hooks'
import { pending } from '@/attachments'
import { answerQuestions, answerThreadQuestions } from '@/agent'
import { type Block } from '../../../../shared/transcript'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { Badge } from '../ui/badge'
import { useEnter } from './enter'

/** Once answered (or skipped), a question stays in the transcript as a short summary. */
export function AskSummary({ b }: { b: Extract<Block, { kind: 'ask' }> }) {
  if (b.status === 'pending') return null // the live question floats above the composer instead
  return (
    <div class={cn(useEnter(b.id, 'enter-soft'), 'rounded-lg border border-dashed px-3 py-2 text-[13px]')}>
      <div class="mb-1 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        <CircleHelp size={12} /> {b.status === 'skipped' ? 'Questions skipped' : 'You answered'}
      </div>
      {b.status === 'answered' && b.answers && (
        <div class="space-y-0.5">
          {b.answers.map((a, i) => (
            <div key={i} class="flex gap-2">
              <span class="shrink-0 text-muted-foreground">{b.questions[i]?.header ?? 'Q'}</span>
              <span class="min-w-0 select-text">{[...a.selected, ...(a.text ? [a.text] : [])].join(', ') || '—'}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** The agent's question, floating above the composer. Several questions are stepped through one at a time. */
export function AskPanel({ b, threadId }: { b: Extract<Block, { kind: 'ask' }>; threadId?: string }) {
  const n = b.questions.length
  const [step, setStep] = useState(0)
  const prevStep = useRef(0)
  const stepChanged = prevStep.current !== step
  prevStep.current = step
  const [sel, setSel] = useState<string[][]>(() => b.questions.map(() => []))
  const [own, setOwn] = useState<string[]>(() => b.questions.map(() => ''))
  const patch = <T,>(arr: T[], i: number, v: T) => arr.map((x, j) => (j === i ? v : x))
  const q = b.questions[step]
  const open = q.options.length === 0
  const answered = (i: number) => sel[i].length > 0 || own[i].trim().length > 0
  const choose = (label: string) => {
    const has = sel[step].includes(label)
    setSel(patch(sel, step, q.multiSelect ? (has ? sel[step].filter((l) => l !== label) : [...sel[step], label]) : has ? [] : [label]))
    if (!q.multiSelect) setOwn(patch(own, step, '')) // one answer: either a choice or their own words
  }
  const typeOwn = (v: string) => {
    setOwn(patch(own, step, v))
    if (!open && !q.multiSelect && v) setSel(patch(sel, step, []))
  }
  const last = step === n - 1
  const send = () => void (threadId ? answerThreadQuestions(threadId, b.callId, b.questions.map((qq, i) => ({ question: qq.question, selected: sel[i], text: own[i].trim() || undefined }))) : answerQuestions(b.callId, b.questions.map((qq, i) => ({ question: qq.question, selected: sel[i], text: own[i].trim() || undefined }))))
  const skip = () => void (threadId ? answerThreadQuestions(threadId, b.callId, null) : answerQuestions(b.callId, null))
  const next = () => (last ? send() : setStep(step + 1))

  return (
    <div class="mx-auto mb-2 max-w-3xl overflow-hidden rounded-xl border border-primary/30 bg-card shadow-lg ring-4 ring-primary/5" role="group" aria-label="Question from Mempengy">
      <div class="flex items-center gap-2 border-b bg-primary/5 px-3.5 py-2 text-[11px] font-medium uppercase tracking-wide text-primary">
        <CircleHelp size={13} /> Mempengy has a question
        {n > 1 && (
          <div class="ml-auto flex items-center gap-1.5 normal-case tracking-normal">
            <Button variant="ghost" size="icon-xs" class="text-foreground hover:bg-primary/10 disabled:opacity-30"  disabled={step === 0} onClick={() => setStep(step - 1)} aria-label="Previous question">
              <ChevronLeft size={14} />
            </Button>
            <span class="tabular-nums">{step + 1} of {n}</span>
            <Button variant="ghost" size="icon-xs" class="text-foreground hover:bg-primary/10 disabled:opacity-30"  disabled={last || !answered(step)} onClick={() => setStep(step + 1)} aria-label="Next question">
              <ChevronRight size={14} />
            </Button>
          </div>
        )}
      </div>
      <div key={step} class={cn(stepChanged && 'enter-soft', 'px-3.5 py-3')}>
        <div class="flex items-start gap-2">
          <Badge variant="primary" shape="pill" class="mt-0.5">{q.header}</Badge>
          <p class="select-text text-[13px] font-medium leading-snug">{q.question}</p>
        </div>
        {!open && (
          <div class="mt-2.5 grid gap-1.5">
            {q.options.map((o) => {
              const on = sel[step].includes(o.label)
              return (
                <button
                  key={o.label}
                  type="button"
                  role={q.multiSelect ? 'checkbox' : 'radio'}
                  aria-checked={on}
                  onClick={() => choose(o.label)}
                  class={cn('flex items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors', on ? 'border-primary bg-primary/5' : 'hover:bg-accent/60')}
                >
                  <span class={cn('mt-0.5 grid size-4 shrink-0 place-items-center border transition-colors', q.multiSelect ? 'rounded-sm' : 'rounded-full', on ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/40')}>
                    {on && <Check size={11} strokeWidth={3} />}
                  </span>
                  <span class="min-w-0">
                    <span class="block text-[13px] font-medium leading-snug">{o.label}</span>
                    {o.description && <span class="mt-0.5 block text-xs leading-snug text-muted-foreground">{o.description}</span>}
                  </span>
                </button>
              )
            })}
          </div>
        )}
        {open ? (
          <textarea
            rows={2}
            autofocus
            value={own[step]}
            onInput={(e) => typeOwn((e.target as HTMLTextAreaElement).value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && answered(step)) {
                e.preventDefault()
                next()
              }
            }}
            placeholder={q.placeholder || 'Type your answer…'}
            class="mt-2.5 block w-full resize-y rounded-lg border bg-transparent px-3 py-2 text-[13px] outline-none transition-shadow placeholder:text-muted-foreground/70 focus:ring-2 focus:ring-ring"
          />
        ) : (
          <input
            value={own[step]}
            onInput={(e) => typeOwn((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.isComposing && answered(step)) next()
            }}
            placeholder="Or write your own answer…"
            class="mt-1.5 h-8 w-full rounded-lg border bg-transparent px-3 text-[13px] outline-none transition-shadow placeholder:text-muted-foreground/70 focus:ring-2 focus:ring-ring"
          />
        )}
      </div>
      <div class="flex items-center gap-2 border-t px-3.5 py-2.5">
        {n > 1 && (
          <div class="mr-auto flex gap-1" aria-hidden="true">
            {b.questions.map((_, i) => (
              <span key={i} class={cn('h-1 rounded-full transition-all', i === step ? 'w-4 bg-primary' : answered(i) ? 'w-1.5 bg-primary/50' : 'w-1.5 bg-muted-foreground/25')} />
            ))}
          </div>
        )}
        <Button size="sm" variant="ghost" class={n > 1 ? '' : 'mr-auto'} onClick={skip}>Skip</Button>
        {step > 0 && <Button size="sm" variant="outline" onClick={() => setStep(step - 1)}>Back</Button>}
        <Button size="sm" disabled={last ? !b.questions.every((_, i) => answered(i)) : !answered(step)} onClick={next}>
          {last ? 'Send answers' : 'Next'}
        </Button>
      </div>
    </div>
  )
}
