import { and, asc, eq } from 'drizzle-orm';
import type { Actor } from '../../../src/shared/actor';
import type { orm as makeOrm } from '../../../src/main/migrations';
import { huddleQuestions } from '../../../src/main/schema';

export type QuestionRow = typeof huddleQuestions.$inferSelect;
export type QuestionStatus = QuestionRow['status'];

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

/** What the user was asked in each huddle, and what they said. */
export class QuestionStore {
  constructor(private orm: ReturnType<typeof makeOrm>) {}

  add(question: NewQuestion): QuestionRow {
    return this.orm
      .insert(huddleQuestions)
      .values({ ...question, createdAt: Date.now() })
      .returning()
      .get();
  }

  get(id: number): QuestionRow | undefined {
    return this.orm.select().from(huddleQuestions).where(eq(huddleQuestions.id, id)).get();
  }

  /** Every question of a huddle, oldest first. */
  list(huddleId: string): QuestionRow[] {
    return this.orm.select().from(huddleQuestions).where(eq(huddleQuestions.huddleId, huddleId)).orderBy(asc(huddleQuestions.id)).all();
  }

  /** The questions that still wait for the user, oldest first. */
  open(huddleId: string): QuestionRow[] {
    return this.list(huddleId).filter((question) => question.status === 'open');
  }

  settle(id: number, status: QuestionStatus, answer = '') {
    this.orm.update(huddleQuestions).set({ status, answer }).where(eq(huddleQuestions.id, id)).run();
  }

  /** Nobody waits for an answer any more: all the open questions of a huddle, or only those of one asker. */
  close(huddleId: string, status: 'unanswered' | 'withdrawn', askedBy?: Actor) {
    this.orm
      .update(huddleQuestions)
      .set({ status })
      .where(and(eq(huddleQuestions.huddleId, huddleId), eq(huddleQuestions.status, 'open'), askedBy ? eq(huddleQuestions.askedBy, askedBy) : undefined))
      .run();
  }
}
