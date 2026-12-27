import type { HuddleRecords } from './records';
import type { Actor } from '@mempengy/shared/feature-api/shared';
import type { HuddleQuestionsTable } from './db-types';

export type QuestionStatus = 'open' | 'answered' | 'skipped' | 'unanswered' | 'withdrawn';

export interface QuestionRow {
  id: number;
  huddleId: string;
  askedBy: Actor;
  messageId: number;
  header: string;
  question: string;
  options: { label: string; description?: string }[];
  recommendation: string;
  why: string;
  status: QuestionStatus;
  answer: string;
  createdAt: number;
}

export interface NewQuestion {
  huddleId: string;
  askedBy: Actor;
  messageId: number;
  header: string;
  question: string;
  options: QuestionRow['options'];
  recommendation: string;
  why: string;
}

type RawQuestionRow = Omit<HuddleQuestionsTable, 'id'> & { id: number };

const toQuestion = (row: RawQuestionRow): QuestionRow => ({
  id: row.id,
  huddleId: row.huddle_id,
  askedBy: row.asked_by as Actor,
  messageId: row.message_id,
  header: row.header,
  question: row.question,
  options: JSON.parse(row.options) as QuestionRow['options'],
  recommendation: row.recommendation,
  why: row.why,
  status: row.status,
  answer: row.answer,
  createdAt: row.created_at
});

/** What the user was asked in each huddle, and what they said. */
export class QuestionStore {
  constructor(private readonly records: HuddleRecords) {}

  add(question: NewQuestion): QuestionRow {
    const row: RawQuestionRow = {
      id: this.records.nextId('questions'),
      huddle_id: question.huddleId,
      asked_by: question.askedBy,
      message_id: question.messageId,
      header: question.header,
      question: question.question,
      options: JSON.stringify(question.options),
      recommendation: question.recommendation,
      why: question.why,
      status: 'open',
      answer: '',
      created_at: Date.now()
    };
    this.records.rows.questions.push(row);
    this.records.write((tx) => tx.insertInto('huddle_questions').values(row).execute());

    return toQuestion(row);
  }

  get(id: number): QuestionRow | undefined {
    const row = this.records.rows.questions.find((item) => item.id === id);

    return row && toQuestion(row);
  }

  list(huddleId: string): QuestionRow[] {
    return this.records.rows.questions.filter((row) => row.huddle_id === huddleId).map(toQuestion);
  }

  /** The questions that still wait for the user, oldest first. */
  open(huddleId: string): QuestionRow[] {
    return this.list(huddleId).filter((question) => question.status === 'open');
  }

  settle(id: number, status: QuestionStatus, answer = ''): void {
    const row = this.records.rows.questions.find((item) => item.id === id);
    if (row) {
      Object.assign(row, { status, answer });
      this.records.write((tx) => tx.updateTable('huddle_questions').set({ status, answer }).where('id', '=', id).execute());
    }
  }

  close(huddleId: string, status: 'unanswered' | 'withdrawn', askedBy?: Actor): void {
    const rows = this.records.rows.questions.filter((row) => row.huddle_id === huddleId && row.status === 'open' && (!askedBy || row.asked_by === askedBy));
    if (rows.length) {
      for (const row of rows) {
        row.status = status;
      }

      this.records.write((tx) =>
        tx
          .updateTable('huddle_questions')
          .set({ status })
          .where(
            'id',
            'in',
            rows.map((row) => row.id)
          )
          .execute()
      );
    }
  }
}
