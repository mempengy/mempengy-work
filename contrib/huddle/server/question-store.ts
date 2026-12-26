import type { DatabaseSync } from 'node:sqlite';
import type { Kysely } from 'kysely';
import { createFeatureKysely } from '../../../src/feature-api/main';
import type { Actor } from '../../../src/feature-api/shared';
import type { HuddleDatabase, HuddleQuestionsTable } from './db-types';
import { execAll, execFirst, execRun } from './query-exec';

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
  private readonly kysely: Kysely<HuddleDatabase>;

  constructor(private readonly db: DatabaseSync) {
    this.kysely = createFeatureKysely<HuddleDatabase>(db);
  }

  add(question: NewQuestion): QuestionRow {
    const row = execFirst(
      this.db,
      this.kysely
        .insertInto('huddle_questions')
        .values({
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
        })
        .returningAll()
    ) as RawQuestionRow;

    return toQuestion(row);
  }

  get(id: number): QuestionRow | undefined {
    const row = execFirst(this.db, this.kysely.selectFrom('huddle_questions').selectAll().where('id', '=', id)) as RawQuestionRow | undefined;

    return row ? toQuestion(row) : undefined;
  }

  /** Every question of a huddle, oldest first. */
  list(huddleId: string): QuestionRow[] {
    const rows = execAll(
      this.db,
      this.kysely.selectFrom('huddle_questions').selectAll().where('huddle_id', '=', huddleId).orderBy('id', 'asc')
    ) as RawQuestionRow[];

    return rows.map(toQuestion);
  }

  /** The questions that still wait for the user, oldest first. */
  open(huddleId: string): QuestionRow[] {
    return this.list(huddleId).filter((question) => question.status === 'open');
  }

  settle(id: number, status: QuestionStatus, answer = ''): void {
    execRun(this.db, this.kysely.updateTable('huddle_questions').set({ status, answer }).where('id', '=', id));
  }

  /** Nobody waits for an answer any more: all the open questions of a huddle, or only those of one asker. */
  close(huddleId: string, status: 'unanswered' | 'withdrawn', askedBy?: Actor): void {
    let query = this.kysely.updateTable('huddle_questions').set({ status }).where('huddle_id', '=', huddleId).where('status', '=', 'open');
    if (askedBy) {
      query = query.where('asked_by', '=', askedBy);
    }

    execRun(this.db, query);
  }
}
