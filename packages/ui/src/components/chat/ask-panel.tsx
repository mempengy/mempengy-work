import { Check, ChevronLeft, ChevronRight, Pencil } from 'lucide-react';
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { answerThreadQuestions } from '@/agent';
import type { AskQuestion } from '@mempengy/shared/events';
import type { Block } from '@mempengy/shared/transcript';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { personaName } from '../../state';
import { copy } from '@mempengy/themes/active';
import { usePaneContext, usePaneThreadId } from '@/pane-context';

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

const replace = <Value,>(list: Value[], i: number, value: Value) => list.map((current, j) => (j === i ? value : current));

/** The list made as long as the questions, which may have grown since it was made. */
const padded = <Value,>(list: Value[], length: number, empty: Value) => [...list, ...Array.from({ length: Math.max(0, length - list.length) }, () => empty)];

type AskBlock = Extract<Block, { kind: 'ask' }>;

/** What the user did with one question: an answer, a skip, or nothing yet. */
export interface PanelAnswer {
  selected: string[];
  text?: string;
  isSkipped: boolean;
}

/**
 * For questions that are not a paused run's: where the answers go, and how the panel words itself. The list may grow while the panel is
 * open; its order must not change.
 */
export interface PanelOptions {
  onAnswer: (answers: PanelAnswer[]) => void;
  /** Who asks the question at this step. */
  from: (step: number) => string;
  /** Shown between the question and the choices. */
  renderDetail: (step: number) => ReactNode;
  skipLabel: string;
  sendLabel: string;
}

/** What has been picked and typed for each question, and the way through them. */
function useAnswers(block: AskBlock, threadId: string | undefined, options: PanelOptions | undefined) {
  const paneThreadId = usePaneThreadId();
  const [step, setStep] = useState(0);
  const [savedSelected, setSelected] = useState<string[][]>([]);
  const [savedOwn, setOwn] = useState<string[]>([]);
  const [savedSkipped, setSkipped] = useState<boolean[]>([]);
  const count = block.questions.length;
  const selected = padded(savedSelected, count, []);
  const own = padded(savedOwn, count, '');
  const skipped = padded(savedSkipped, count, false);
  const question = block.questions[step];
  const isFreeText = question.options.length === 0;
  const isLast = step === block.questions.length - 1;
  const isAnswered = (i: number) => selected[i].length > 0 || own[i].trim().length > 0;
  const canSubmit = isLast ? block.questions.some((_, i) => isAnswered(i)) : isAnswered(step);

  const choose = (label: string) => {
    setSelected(replace(selected, step, nextChoices(selected[step], label, !!question.multiSelect)));
    if (!question.multiSelect) {
      setOwn(replace(own, step, ''));
    } // one answer: either a choice or their own words
  };

  const typeOwn = (text: string) => {
    setOwn(replace(own, step, text));
    if (!isFreeText && !question.multiSelect && text) {
      setSelected(replace(selected, step, []));
    }
  };

  const submitAnswers = (nextSelected: string[][], nextOwn: string[], nextSkipped: boolean[]) => {
    if (options) {
      options.onAnswer(
        nextSelected.map((chosen, i) => {
          const text = nextOwn[i].trim() || undefined;

          return { selected: chosen, text, isSkipped: nextSkipped[i] && !chosen.length && !text };
        })
      );

      return;
    }

    const isAnyAnswered = block.questions.some((_, i) => nextSelected[i].length > 0 || nextOwn[i].trim().length > 0);
    const payload = isAnyAnswered
      ? block.questions.map((asked, i) => ({ question: asked.question, selected: nextSelected[i], text: nextOwn[i].trim() || undefined }))
      : null;
    void answerThreadQuestions(threadId ?? paneThreadId, block.callId, payload);
  };

  const next = () => (isLast ? submitAnswers(selected, own, skipped) : setStep(step + 1));
  const skip = () => {
    const nextSelected = replace(selected, step, []);
    const nextOwn = replace(own, step, '');
    const nextSkipped = replace(skipped, step, true);
    setSelected(nextSelected);
    setOwn(nextOwn);
    setSkipped(nextSkipped);
    if (isLast) {
      submitAnswers(nextSelected, nextOwn, nextSkipped);
    } else {
      setStep(step + 1);
    }
  };

  return { step, setStep, question, isFreeText, isLast, canSubmit, chosen: selected[step], own: own[step], choose, typeOwn, next, skip };
}

type Answers = ReturnType<typeof useAnswers>;

/** Whether the key belongs to something else: a shortcut, a field, or a handler that got there first. */
function isKeyTaken(e: KeyboardEvent): boolean {
  const target = e.target as HTMLElement | null;
  const tag = target?.tagName;
  // Typing in a field or a document, such as a number in a paragraph, is never an answer.
  const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!target?.isContentEditable;

  return e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isTyping;
}

/** Keyboard-first answering: 1–9 selects an option, Enter advances, Left/Right steps between questions. */
function actionFor(e: KeyboardEvent, answers: Answers): (() => void) | undefined {
  const { step, setStep, question, isLast, canSubmit, choose, next } = answers;
  if (!answers.isFreeText && e.key >= '1' && e.key <= '9') {
    const option = question.options[Number(e.key) - 1];

    return option && (() => choose(option.label));
  }

  if (e.key === 'Enter') {
    return !e.shiftKey && !e.isComposing && canSubmit ? next : undefined;
  }

  if (e.key === 'ArrowLeft') {
    return step > 0 ? () => setStep(step - 1) : undefined;
  }

  return e.key === 'ArrowRight' && !isLast ? () => setStep(step + 1) : undefined;
}

function Stepper({ step, count, onStep }: { step: number; count: number; onStep: (step: number) => void }) {
  return (
    <div className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
      <Button
        variant="ghost"
        size="icon-xs"
        className="text-muted-foreground hover:text-foreground disabled:opacity-30"
        disabled={step === 0}
        onClick={() => onStep(step - 1)}
        aria-label={copy.chat.ask.previous}
      >
        <ChevronLeft size={14} />
      </Button>
      <span className="px-0.5 tabular-nums">
        {step + 1} / {count}
      </span>
      <Button
        variant="ghost"
        size="icon-xs"
        className="text-muted-foreground hover:text-foreground disabled:opacity-30"
        disabled={step === count - 1}
        onClick={() => onStep(step + 1)}
        aria-label={copy.chat.ask.next}
      >
        <ChevronRight size={14} />
      </Button>
    </div>
  );
}

interface OptionProps {
  option: AskQuestion['options'][number];
  index: number;
  isMultiSelect: boolean;
  isChosen: boolean;
  onChoose: () => void;
}

function Option({ option, index, isMultiSelect, isChosen, onChoose }: OptionProps) {
  const mark = isMultiSelect ? <Check size={10} strokeWidth={3} /> : <span className="size-1.5 rounded-full bg-primary-foreground" />;

  return (
    <button
      type="button"
      role={isMultiSelect ? 'checkbox' : 'radio'}
      aria-checked={isChosen}
      onClick={onChoose}
      className={cn('group flex items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors', isChosen ? 'bg-primary/[0.08]' : 'hover:bg-muted/55')}
    >
      <span
        className={cn(
          'grid size-4 shrink-0 place-items-center border transition-colors',
          isMultiSelect ? 'rounded-[5px]' : 'rounded-full',
          isChosen ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/35 group-hover:border-muted-foreground/60'
        )}
      >
        {isChosen && mark}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium leading-snug text-foreground">{option.label}</span>
        {option.description && <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">{option.description}</span>}
      </span>
      {index < 9 && (
        <span
          className={cn(
            'hidden shrink-0 font-mono text-[11px] tabular-nums transition-colors sm:inline',
            isChosen ? 'text-primary' : 'text-muted-foreground/40 group-hover:text-muted-foreground/80'
          )}
        >
          {index + 1}
        </span>
      )}
    </button>
  );
}

/** The last choice: their own words. */
function OwnAnswer({ answers }: { answers: Answers }) {
  const hasText = !!answers.own.trim();

  return (
    <label
      className={cn(
        'flex cursor-text items-center gap-3 rounded-lg px-2.5 py-2 transition-colors',
        hasText ? 'bg-primary/[0.08]' : 'hover:bg-muted/55 focus-within:bg-muted/55'
      )}
    >
      <span className="grid size-4 shrink-0 place-items-center">
        <Pencil size={13} className={cn('transition-colors', hasText ? 'text-primary' : 'text-muted-foreground/60')} />
      </span>
      <input
        value={answers.own}
        onChange={(e) => answers.typeOwn((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && answers.canSubmit) {
            answers.next();
          }
        }}
        placeholder={copy.chat.ask.ownAnswer}
        className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground/70"
      />
    </label>
  );
}

function Choices({ answers }: { answers: Answers }) {
  const { question, chosen } = answers;
  if (answers.isFreeText) {
    return (
      <textarea
        rows={2}
        autoFocus
        value={answers.own}
        onChange={(e) => answers.typeOwn((e.target as HTMLTextAreaElement).value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && answers.canSubmit) {
            e.preventDefault();
            answers.next();
          }
        }}
        placeholder={question.placeholder || copy.chat.ask.typeAnswer}
        className="mt-3 block w-full resize-y rounded-xl border bg-muted/35 px-3.5 py-2.5 text-[13px] outline-none transition-[border-color,background-color] placeholder:text-muted-foreground/70 focus:border-primary/40 focus:bg-card"
      />
    );
  }

  return (
    <div className="-mx-1.5 mt-2.5 grid gap-0.5">
      {question.options.map((option, i) => (
        <Option
          key={option.label}
          option={option}
          index={i}
          isMultiSelect={!!question.multiSelect}
          isChosen={chosen.includes(option.label)}
          onChoose={() => answers.choose(option.label)}
        />
      ))}
      <OwnAnswer answers={answers} />
    </div>
  );
}

function Actions({ answers, options }: { answers: Answers; options?: PanelOptions }) {
  const { step, question, isFreeText } = answers;

  return (
    <div className="flex items-center gap-2 px-4 pb-3 pt-0.5">
      <span className="hidden text-[11px] text-muted-foreground/80 sm:inline">
        {!isFreeText ? copy.chat.ask.keys(Math.min(9, question.options.length)) : copy.chat.ask.continue}
      </span>
      <div className="ml-auto flex items-center gap-1.5">
        <Button size="sm" variant="ghost" className="h-8 rounded-lg" onClick={answers.skip}>
          {options?.skipLabel ?? copy.common.skip}
        </Button>
        {step > 0 && (
          <Button size="sm" variant="outline" className="h-8 rounded-lg" onClick={() => answers.setStep(step - 1)}>
            {copy.common.back}
          </Button>
        )}
        <Button size="sm" className="h-8 rounded-lg px-3.5" disabled={!answers.canSubmit} onClick={answers.next}>
          {answers.isLast ? (options?.sendLabel ?? copy.chat.ask.send) : copy.common.next}
        </Button>
      </div>
    </div>
  );
}

/** The agent's question, floating above the composer. Several questions are stepped through one at a time. */
export function AskPanel({ b, threadId, options }: { b: AskBlock; threadId?: string; options?: PanelOptions }) {
  const count = b.questions.length;
  const answers = useAnswers(b, threadId, options);
  const { step, question } = answers;
  const previousStep = useRef(0);
  const direction = slideDirection(step, previousStep.current);
  previousStep.current = step;

  // Every split pane listens on the window, so only the focused one answers to the keys.
  const isFocused = usePaneContext()?.isFocused ?? true;

  useEffect(() => {
    if (!isFocused) {
      return;
    }

    const handleKey = (e: KeyboardEvent) => {
      const action = isKeyTaken(e) ? undefined : actionFor(e, answers);
      if (action) {
        e.preventDefault();
        action();
      }
    };

    window.addEventListener('keydown', handleKey);

    return () => window.removeEventListener('keydown', handleKey);
  });

  return (
    <div
      className="enter mx-auto mb-2.5 max-w-3xl overflow-hidden rounded-2xl border bg-card shadow-composer"
      role="group"
      aria-label={copy.chat.ask.from(options?.from(step) ?? personaName())}
    >
      {count > 1 && (
        <div className="h-[2px] w-full bg-muted/70">
          <div className="h-full bg-primary transition-[width] duration-300 ease-[var(--ease)]" style={{ width: `${((step + 1) / count) * 100}%` }} />
        </div>
      )}
      <div className="flex items-center gap-2 px-4 pt-3.5 pb-1">
        <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{question.header || copy.chat.ask.question}</span>
        {question.multiSelect && <span className="text-[11px] text-muted-foreground/75">{copy.chat.ask.selectAny}</span>}
        {count > 1 && <Stepper step={step} count={count} onStep={answers.setStep} />}
      </div>
      <div
        key={step}
        className={cn(
          'px-4 pb-3.5 pt-1',
          direction === 'next' && 'animate-[step-next_0.18s_var(--ease)]',
          direction === 'prev' && 'animate-[step-prev_0.18s_var(--ease)]'
        )}
      >
        <p className="select-text text-[15px] font-semibold leading-snug tracking-[-0.015em] text-foreground">{question.question}</p>
        {options?.renderDetail(step)}
        <Choices answers={answers} />
      </div>
      <Actions answers={answers} options={options} />
    </div>
  );
}
