import { useRef } from 'preact/hooks';
import type { HuddleQuestion } from '../../common/types';
import { copy } from '../../../../src/themes/active';
import { AskPanel, type PanelAnswer } from '../../../../src/renderer/src/components/chat/ask-panel';
import { ProfilePopover, profileForName } from '../../../../src/renderer/src/actors/ProfilePopover';
import { ipcErrorMessage } from '@/lib/errors';
import { notice } from '../../../../src/renderer/src/state';
import { isHuddleLive } from '../members';
import { huddleOf } from '../state';
import { usePaneThreadId } from '@/pane-context';
import { huddleClient } from '../client';

/** Experts of a chat's huddle wait for an answer from the user. */
export const isQuestionCardShown = (threadId: string | null) => isHuddleLive(threadId) && !!huddleOf(threadId)?.questions?.length;

/** What the one who asked advises, and what depends on the answer. */
function Advice({ question }: { question: HuddleQuestion }) {
  const words = copy.huddle.questionCard;
  const label = words.advises(question.name);
  const index = label.indexOf(question.name);
  const profile = profileForName(question.name);

  return (
    <div class="mt-1.5 space-y-0.5 text-[13px] leading-snug text-muted-foreground">
      {question.recommendation && (
        <p>
          <span class="font-medium text-foreground/80">
            {index >= 0 && profile ? (
              <>
                {label.slice(0, index)}
                <ProfilePopover profile={profile}>{question.name}</ProfilePopover>
                {label.slice(index + question.name.length)}
              </>
            ) : (
              label
            )}
          </span>{' '}
          {question.recommendation}
        </p>
      )}
      {question.why && (
        <p>
          <span class="font-medium text-foreground/80">{words.why}</span> {question.why}
        </p>
      )}
    </div>
  );
}

/**
 * Which card the open questions belong to. New questions join the card that is open, so nothing typed is lost. When one of them goes, the
 * others move up a place, and a new card keeps an answer from landing on the wrong question.
 */
function useCardKey(questions: HuddleQuestion[]): number {
  const card = useRef<{ key: number; ids: number[] }>({ key: 0, ids: [] });
  const ids = questions.map((question) => question.id);
  const isSameCard = card.current.ids.every((id, i) => ids[i] === id);
  card.current = { key: isSameCard ? card.current.key : card.current.key + 1, ids };

  return card.current.key;
}

/** Everything the experts have asked the user, on one card, a question at a time. The experts work on meanwhile. */
export function QuestionCard() {
  const threadId = usePaneThreadId();
  const huddle = huddleOf(threadId);
  const questions = huddle?.questions ?? [];
  const cardKey = useCardKey(questions);
  if (!threadId || !questions.length) {
    return null;
  }

  const words = copy.huddle.questionCard;
  const send = async (answers: PanelAnswer[]) => {
    try {
      await huddleClient.answer(
        threadId,
        answers.map((answer, i) => ({ id: questions[i].id, ...answer }))
      );
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    }
  };

  return (
    <AskPanel
      key={`${huddle?.id}-${cardKey}`}
      b={{
        id: 0,
        kind: 'ask',
        callId: '',
        status: 'pending',
        questions: questions.map(({ name, question, options }) => ({ question, header: words.asks(name), options, multiSelect: false }))
      }}
      options={{
        onAnswer: (answers) => void send(answers),
        from: (step) => questions[step].name,
        renderDetail: (step) => <Advice question={questions[step]} />,
        skipLabel: words.skip,
        sendLabel: words.send
      }}
    />
  );
}
