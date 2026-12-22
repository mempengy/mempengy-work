import { Check, ChevronLeft, ChevronRight, CircleHelp, Pencil } from 'lucide-preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { answerQuestions, answerThreadQuestions } from '@/agent';
import { type Block } from '../../../../shared/transcript';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { useEnter } from './enter';
import { personaName } from '../../state';
import { copy } from '../../../../themes/active';

/** Once answered (or skipped), a question stays in the transcript as a short summary. */
export function AskSummary({ b }: { b: Extract<Block, { kind: 'ask' }> }) {
  const enter = useEnter(b.id, 'enter-soft');

  if (b.status === 'pending') {
    return null;
  } // the live question floats above the composer instead

  const hasAnswers = b.status === 'answered' && !!b.answers?.length;

  return (
    <div class={cn(enter, 'rounded-xl border border-border/70 bg-muted/35 px-3.5 py-2.5 text-[13px] shadow-card')}>
      <div class="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
        <CircleHelp size={12} class="shrink-0" />
        <span>{b.status === 'skipped' ? copy.chat.ask.skipped : copy.chat.ask.answered}</span>
      </div>
      {hasAnswers && (
        <div class="mt-1.5 space-y-1">
          {b.answers!.map((answer, i) => (
            <div key={i} class="flex gap-2.5">
              <span class="shrink-0 text-muted-foreground">{b.questions[i]?.header ?? copy.chat.ask.q}</span>
              <span class="min-w-0 select-text font-medium">{[...answer.selected, ...(answer.text ? [answer.text] : [])].join(', ') || '—'}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function slideDirection(step: number, previousStep: number): 'next' | 'prev' | null {
  if (step > previousStep) {
    return 'next';
  }

  return step < previousStep ? 'prev' : null;
}

/** The chosen labels after clicking one: single choice swaps or clears, multiple choice toggles. */
function nextChoices(chosen: string[], label: string, isMultiSelect: boolean): string[] {
  const isChosen = chosen.includes(label);
  if (!isMultiSelect) {
    return isChosen ? [] : [label];
  }

  return isChosen ? chosen.filter((other) => other !== label) : [...chosen, label];
}

/** The agent's question, floating above the composer. Several questions are stepped through one at a time. */
export function AskPanel({ b, threadId }: { b: Extract<Block, { kind: 'ask' }>; threadId?: string }) {
  const count = b.questions.length;
  const [step, setStep] = useState(0);
  const prevStep = useRef(0);
  const dir = slideDirection(step, prevStep.current);
  prevStep.current = step;
  const [sel, setSel] = useState<string[][]>(() => b.questions.map(() => []));
  const [own, setOwn] = useState<string[]>(() => b.questions.map(() => ''));
  const patch = <Value,>(list: Value[], i: number, value: Value) => list.map((current, j) => (j === i ? value : current));
  const question = b.questions[step];
  const open = question.options.length === 0;
  const answered = (i: number) => sel[i].length > 0 || own[i].trim().length > 0;
  const choose = (label: string) => {
    setSel(patch(sel, step, nextChoices(sel[step], label, !!question.multiSelect)));
    if (!question.multiSelect) {
      setOwn(patch(own, step, ''));
    } // one answer: either a choice or their own words
  };

  const typeOwn = (text: string) => {
    setOwn(patch(own, step, text));
    if (!open && !question.multiSelect && text) {
      setSel(patch(sel, step, []));
    }
  };

  const last = step === count - 1;
  const canSubmit = last ? b.questions.some((_, i) => answered(i)) : answered(step);
  const submitAnswers = (nextSel: string[][], nextOwn: string[]) => {
    const anyAnswered = b.questions.some((_, i) => nextSel[i].length > 0 || nextOwn[i].trim().length > 0);
    const payload = anyAnswered ? b.questions.map((qq, i) => ({ question: qq.question, selected: nextSel[i], text: nextOwn[i].trim() || undefined })) : null;
    void (threadId ? answerThreadQuestions(threadId, b.callId, payload) : answerQuestions(b.callId, payload));
  };

  const send = () => submitAnswers(sel, own);
  const skip = () => {
    const nextSel = patch(sel, step, []);
    const nextOwn = patch(own, step, '');
    setSel(nextSel);
    setOwn(nextOwn);
    if (last) {
      submitAnswers(nextSel, nextOwn);
    } else {
      setStep(step + 1);
    }
  };

  const next = () => (last ? send() : setStep(step + 1));

  // Keyboard-first answering: 1–9 selects an option, Enter advances, Left/Right steps between questions.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }

      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        return;
      }

      if (!open && e.key >= '1' && e.key <= '9') {
        const idx = Number(e.key) - 1;
        if (idx < question.options.length) {
          e.preventDefault();
          choose(question.options[idx].label);
        }
      } else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && canSubmit) {
        e.preventDefault();
        next();
      } else if (e.key === 'ArrowLeft' && step > 0) {
        e.preventDefault();
        setStep(step - 1);
      } else if (e.key === 'ArrowRight' && !last) {
        e.preventDefault();
        setStep(step + 1);
      }
    };

    window.addEventListener('keydown', onKey);

    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div
      class="enter mx-auto mb-2.5 max-w-3xl overflow-hidden rounded-2xl border bg-card shadow-composer"
      role="group"
      aria-label={copy.chat.ask.from(personaName())}
    >
      {count > 1 && (
        <div class="h-[2px] w-full bg-muted/70">
          <div class="h-full bg-primary transition-[width] duration-300 ease-[var(--ease)]" style={{ width: `${((step + 1) / count) * 100}%` }} />
        </div>
      )}
      <div class="flex items-center gap-2 px-4 pt-3.5 pb-1">
        <span class="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{question.header || copy.chat.ask.question}</span>
        {question.multiSelect && <span class="text-[11px] text-muted-foreground/75">{copy.chat.ask.selectAny}</span>}
        {count > 1 && (
          <div class="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
            <Button
              variant="ghost"
              size="icon-xs"
              class="text-muted-foreground hover:text-foreground disabled:opacity-30"
              disabled={step === 0}
              onClick={() => setStep(step - 1)}
              aria-label={copy.chat.ask.previous}
            >
              <ChevronLeft size={14} />
            </Button>
            <span class="px-0.5 tabular-nums">
              {step + 1} / {count}
            </span>
            <Button
              variant="ghost"
              size="icon-xs"
              class="text-muted-foreground hover:text-foreground disabled:opacity-30"
              disabled={last}
              onClick={() => setStep(step + 1)}
              aria-label={copy.chat.ask.next}
            >
              <ChevronRight size={14} />
            </Button>
          </div>
        )}
      </div>
      <div
        key={step}
        class={cn('px-4 pb-3.5 pt-1', dir === 'next' && 'animate-[step-next_0.18s_var(--ease)]', dir === 'prev' && 'animate-[step-prev_0.18s_var(--ease)]')}
      >
        <p class="select-text text-[15px] font-semibold leading-snug tracking-[-0.015em] text-foreground">{question.question}</p>
        {!open && (
          <div class="-mx-1.5 mt-2.5 grid gap-0.5">
            {question.options.map((option, idx) => {
              const on = sel[step].includes(option.label);

              return (
                <button
                  key={option.label}
                  type="button"
                  role={question.multiSelect ? 'checkbox' : 'radio'}
                  aria-checked={on}
                  onClick={() => choose(option.label)}
                  class={cn('group flex items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors', on ? 'bg-primary/[0.08]' : 'hover:bg-muted/55')}
                >
                  <span
                    class={cn(
                      'grid size-4 shrink-0 place-items-center border transition-colors',
                      question.multiSelect ? 'rounded-[5px]' : 'rounded-full',
                      on ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/35 group-hover:border-muted-foreground/60'
                    )}
                  >
                    {on && (question.multiSelect ? <Check size={10} strokeWidth={3} /> : <span class="size-1.5 rounded-full bg-primary-foreground" />)}
                  </span>
                  <span class="min-w-0 flex-1">
                    <span class="block text-[13px] font-medium leading-snug text-foreground">{option.label}</span>
                    {option.description && <span class="mt-0.5 block text-xs leading-snug text-muted-foreground">{option.description}</span>}
                  </span>
                  {idx < 9 && (
                    <span
                      class={cn(
                        'hidden shrink-0 font-mono text-[11px] tabular-nums transition-colors sm:inline',
                        on ? 'text-primary' : 'text-muted-foreground/40 group-hover:text-muted-foreground/80'
                      )}
                    >
                      {idx + 1}
                    </span>
                  )}
                </button>
              );
            })}
            <label
              class={cn(
                'flex cursor-text items-center gap-3 rounded-lg px-2.5 py-2 transition-colors',
                own[step].trim() ? 'bg-primary/[0.08]' : 'hover:bg-muted/55 focus-within:bg-muted/55'
              )}
            >
              <span class="grid size-4 shrink-0 place-items-center">
                <Pencil size={13} class={cn('transition-colors', own[step].trim() ? 'text-primary' : 'text-muted-foreground/60')} />
              </span>
              <input
                value={own[step]}
                onInput={(e) => typeOwn((e.target as HTMLInputElement).value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.isComposing && canSubmit) {
                    next();
                  }
                }}
                placeholder={copy.chat.ask.ownAnswer}
                class="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground/70"
              />
            </label>
          </div>
        )}
        {open && (
          <textarea
            rows={2}
            autofocus
            value={own[step]}
            onInput={(e) => typeOwn((e.target as HTMLTextAreaElement).value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && canSubmit) {
                e.preventDefault();
                next();
              }
            }}
            placeholder={question.placeholder || copy.chat.ask.typeAnswer}
            class="mt-3 block w-full resize-y rounded-xl border bg-muted/35 px-3.5 py-2.5 text-[13px] outline-none transition-[border-color,background-color] placeholder:text-muted-foreground/70 focus:border-primary/40 focus:bg-card"
          />
        )}
      </div>
      <div class="flex items-center gap-2 px-4 pb-3 pt-0.5">
        <span class="hidden text-[11px] text-muted-foreground/80 sm:inline">
          {!open ? copy.chat.ask.keys(Math.min(9, question.options.length)) : copy.chat.ask.continue}
        </span>
        <div class="ml-auto flex items-center gap-1.5">
          <Button size="sm" variant="ghost" class="h-8 rounded-lg" onClick={skip}>
            {copy.common.skip}
          </Button>
          {step > 0 && (
            <Button size="sm" variant="outline" class="h-8 rounded-lg" onClick={() => setStep(step - 1)}>
              {copy.common.back}
            </Button>
          )}
          <Button size="sm" class="h-8 rounded-lg px-3.5" disabled={!canSubmit} onClick={next}>
            {last ? copy.chat.ask.send : copy.common.next}
          </Button>
        </div>
      </div>
    </div>
  );
}
