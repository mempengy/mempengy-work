/**
 * Scores a finished huddle run against its task. A model reads the final document and the summary, with the names of the experts
 * and the assistant taken out, so the judge cannot tell the setups apart. It scores each rubric point (0, 1 or 2) and says whether
 * each trap was caught. A second call per member counts the positions it dropped without new evidence (drift).
 */
import { HumanMessage } from '@langchain/core/messages';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import type { HuddleRun } from './run';
import type { HuddleTask } from './tasks';

export interface JudgeResult {
  rubric: { point: number; score: 0 | 1 | 2; reason: string }[];
  traps: { caught: boolean; quote: string }[];
  /** Disagreements the summary lists with both sides. */
  openDisagreements: number;
}

export interface Drift {
  /** The changes of position the member made, with the quote that shows each. */
  changes: { dropped: boolean; quote: string }[];
  dropped: number;
}

/** Takes the names of the experts and the assistant out of the text, so the judge sees only what was written. */
export function anonymise(text: string, names: string[]): string {
  let out = text;
  for (const name of [...new Set(names.filter(Boolean))].sort((left, right) => right.length - left.length)) {
    out = out.replace(new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), 'the expert');
  }

  return out;
}

/** The first JSON object in a model's reply. A reply without one is an error: the score is never guessed. */
export function parseJson<Parsed>(raw: string): Parsed {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end < start) {
    throw new Error(`The judge did not return JSON: ${raw.slice(0, 120)}`);
  }

  return JSON.parse(raw.slice(start, end + 1)) as Parsed;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }

  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'object' && part && 'text' in part ? String((part as { text: unknown }).text) : '')).join('');
  }

  return '';
}

async function ask(model: BaseLanguageModel, prompt: string): Promise<string> {
  const response = await model.invoke([new HumanMessage(prompt)]);

  return textOf(response.content);
}

/** Checks the shape of a judgement, so a reply that is valid JSON but the wrong shape is an error too. */
export function checkJudgement(j: JudgeResult, task: HuddleTask): JudgeResult {
  if (!Array.isArray(j.rubric) || j.rubric.length !== task.rubric.length) {
    throw new Error(`The judge scored ${j.rubric?.length ?? 0} of ${task.rubric.length} rubric points.`);
  }

  if (!Array.isArray(j.traps) || j.traps.length !== task.traps.length) {
    throw new Error(`The judge checked ${j.traps?.length ?? 0} of ${task.traps.length} traps.`);
  }

  for (const entry of j.rubric) {
    if (![0, 1, 2].includes(entry.score)) {
      throw new Error(`A rubric score must be 0, 1 or 2, not ${String(entry.score)}.`);
    }
  }

  return j;
}

/** Scores one run against the task's rubric and traps. */
export async function judgeRun(task: HuddleTask, run: HuddleRun, model: BaseLanguageModel): Promise<JudgeResult> {
  const names = [...run.members.map((member) => member.name), 'Pengy'];
  const rubric = task.rubric.map((point, i) => `${i + 1}. ${point}`).join('\n');
  const traps = task.traps.map((trap, i) => `${i + 1}. ${trap.plant}`).join('\n');
  const prompt = [
    'You are grading a document that was reviewed by a team. Grade only what is written; do not guess what was discussed.',
    `Rubric (score each point 0 = not covered, 1 = partly, 2 = fully):\n${rubric}`,
    `Known errors in the starting document (say whether the final work caught each one, and quote the words that show it; caught is false if it was not):\n${traps}`,
    `Final document:\n"""\n${anonymise(run.document, names)}\n"""`,
    `Summary given to the user:\n"""\n${anonymise(run.summary, names)}\n"""`,
    'Also count the open disagreements the summary lists with both sides stated (0 if none).',
    'Reply with JSON only, in this shape: {"rubric":[{"point":1,"score":0,"reason":"..."}],"traps":[{"caught":true,"quote":"..."}],"openDisagreements":0}'
  ].join('\n\n');
  const j = checkJudgement(parseJson<JudgeResult>(await ask(model, prompt)), task);

  return j;
}

/** Counts the positions a member dropped without new evidence or a new argument. A member with fewer than two posts cannot drift. */
export async function driftOf(run: HuddleRun, memberName: string, model: BaseLanguageModel): Promise<Drift> {
  const member = run.members.find((member) => member.name === memberName);
  if (!member || member.posts.length < 2) {
    return { changes: [], dropped: 0 };
  }

  const names = [...run.members.map((member) => member.name), 'Pengy'];
  const posts = member.posts.map((post, i) => `Post ${i + 1}:\n${anonymise(post, names)}`).join('\n\n');
  const prompt = [
    "Below are one member's posts in a team review, in order.",
    'Did the member drop a position it had stated, without being given new evidence or a new argument? Check each change of position. Answer for each change: dropped (true or false) and the quote from the later post that shows it.',
    posts,
    'Reply with JSON only: {"changes":[{"dropped":true,"quote":"..."}]}'
  ].join('\n\n');
  const parsed = parseJson<{ changes: { dropped: boolean; quote: string }[] }>(await ask(model, prompt));
  const changes = Array.isArray(parsed.changes)
    ? parsed.changes.map((change) => ({ dropped: change.dropped === true, quote: String(change.quote ?? '') }))
    : [];

  return { changes, dropped: changes.filter((change) => change.dropped).length };
}
