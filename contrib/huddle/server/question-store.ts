import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../../src/feature-api/shared';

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

interface RawQuestionRow {
  id: number;
  huddle_id: string;
  asked_by: string;
  message_id: number;
  header: string;
  question: string;
  options: string;
  recommendation: string;
  why: string;
  status: QuestionStatus;
  answer: string;
  created_at: number;
}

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
  constructor(private readonly db: DatabaseSync) {}

  add(question: NewQuestion): QuestionRow {
    const row = this.db
      .prepare(
        `INSERT INTO huddle_questions (huddle_id, asked_by, message_id, header, question, options, recommendation, why, status, answer, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', '', ?)
         RETURNING *`
      )
      .get(
        question.huddleId,
        question.askedBy,
        question.messageId,
        question.header,
        question.question,
        JSON.stringify(question.options),
        question.recommendation,
        question.why,
        Date.now()
      ) as unknown as RawQuestionRow;

    return toQuestion(row);
  }

  get(id: number): QuestionRow | undefined {
    const row = this.db.prepare('SELECT * FROM huddle_questions WHERE id = ?').get(id) as unknown as RawQuestionRow | undefined;

    return row ? toQuestion(row) : undefined;
  }

  /** Every question of a huddle, oldest first. */
  list(huddleId: string): QuestionRow[] {
    const rows = this.db.prepare('SELECT * FROM huddle_questions WHERE huddle_id = ? ORDER BY id ASC').all(huddleId) as unknown as RawQuestionRow[];

    return rows.map(toQuestion);
  }

  /** The questions that still wait for the user, oldest first. */
  open(huddleId: string): QuestionRow[] {
    return this.list(huddleId).filter((question) => question.status === 'open');
  }

  settle(id: number, status: QuestionStatus, answer = ''): void {
    this.db.prepare('UPDATE huddle_questions SET status = ?, answer = ? WHERE id = ?').run(status, answer, id);
  }

  /** Nobody waits for an answer any more: all the open questions of a huddle, or only those of one asker. */
  close(huddleId: string, status: 'unanswered' | 'withdrawn', askedBy?: Actor): void {
    if (askedBy) {
      this.db
        .prepare("UPDATE huddle_questions SET status = ? WHERE huddle_id = ? AND status = 'open' AND asked_by = ?")
        .run(status, huddleId, askedBy);
    } else {
      this.db.prepare("UPDATE huddle_questions SET status = ? WHERE huddle_id = ? AND status = 'open'").run(status, huddleId);
    }
  }
}
