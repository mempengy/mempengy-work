import { randomUUID } from 'node:crypto';
import { AIMessage, HumanMessage, SystemMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { tool, type StructuredToolInterface } from '@langchain/core/tools';
import { z } from 'zod';
import type { FeatureContext } from '@mempengy/feature-api/main';
import { estimateDiffTokens, extractHunkContext, formatNumberedDiff, resolveDiffAnchor } from '@mempengy/shared/features/code-review/common/diff-parser';
import type { CommentThread, DiffFile, DiffSide, FindingSeverity, LoadedReview, PrivateNote } from '@mempengy/shared/features/code-review/common/types';
import { codeReviewContract } from '@mempengy/shared/features/code-review/shared';
import type { CodeLookup } from './code-lookup';
import { blameLocalFile, readLocalFileRange, searchLocalRepo } from './git-provider';
import { settleWithin } from './settle';
import type { CodeReviewStore } from './store';

export interface ActiveReviewContext {
  review: LoadedReview;
  lookup?: CodeLookup;
  fetchRemoteFile?: (filePath: string) => Promise<string>;
}

const SINGLE_TRACE_MAX_FILES = 8;
const SINGLE_TRACE_MAX_TOKENS = 10_000;
const BATCH_MAX_FILES = 5;
const BATCH_MAX_TOKENS = 8_000;
const PARALLEL_CONCURRENCY = 3;
const MAX_FINDINGS_PER_FILE = 5;
const MAX_FINDINGS_TOTAL = 15;

const BASE_REVIEW_MECHANICS = [
  'You are reviewing a code diff. Lines are pre-numbered with side markers (`-` = old file line, `+` or space = new file line).',
  'Use the read-only lookup tools (`read_file_range`, `search_code`, `find_files`, `git_blame`) to verify callers, types, or surrounding code before claiming a bug.',
  "Report each concrete finding by calling `report_finding` with the exact `filePath`, `side`, `line`, `severity` (`bug` or `idea`), `shortTitle`, concise `body`, and a clean `suggestedReply` written directly in a developer's own voice (no AI or assistant framing).",
  'Do not repeat issues already raised in existing comments. When done, call `finish_review` with a crisp 2-3 sentence summary. Zero findings is valid for clean code.'
].join('\n');

const DEFAULT_CRITERIA =
  'Default criteria (no skills selected): flag concrete bugs, race conditions, security flaws, broken edge cases, or clear risks. Skip formatting, naming nitpicks, and linter rules.';

const INLINE_QA_PROMPT = [
  "You are answering a developer's private question about a code diff.",
  'Be direct, concise, and grounded in the code. Use `read_file_range`, `search_code`, or `find_files` if you need to check callers or surrounding code.',
  'If your answer points out an issue or phrasing the developer might want to post as a PR/MR reply, optionally include a clean human-voice draft wrapped in <suggested_reply>...</suggested_reply> at the end (no AI framing, no assistant mentions).'
].join('\n');

function extractText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }

  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : ''))
      .join('');
  }

  return '';
}

function splitSuggestedReply(raw: string): { body: string; suggestedReply: string | null } {
  const match = /<suggested_reply>([\s\S]*?)<\/suggested_reply>/i.exec(raw);
  if (!match) {
    return { body: raw.trim(), suggestedReply: null };
  }

  const suggestedReply = match[1].trim() || null;
  const body = raw.replace(match[0], '').trim();

  return { body: body || suggestedReply || '', suggestedReply };
}

function groupFilesForMapReduce(files: readonly DiffFile[]): DiffFile[][] {
  const reviewable = files.filter((file) => !file.isBinary && file.hunks.length > 0);
  const byDir = new Map<string, DiffFile[]>();
  for (const file of reviewable) {
    const parts = file.path.split('/');
    const key = parts.length > 1 ? parts.slice(0, -1).join('/') : '.';
    const list = byDir.get(key) ?? [];
    list.push(file);
    byDir.set(key, list);
  }

  const batches: DiffFile[][] = [];
  let current: DiffFile[] = [];
  let currentTokens = 0;

  for (const group of byDir.values()) {
    for (const file of group) {
      const fileTokens = estimateDiffTokens([file]);
      if (current.length > 0 && (current.length >= BATCH_MAX_FILES || currentTokens + fileTokens > BATCH_MAX_TOKENS)) {
        batches.push(current);
        current = [];
        currentTokens = 0;
      }

      current.push(file);
      currentTokens += fileTokens;
    }
  }

  if (current.length > 0) {
    batches.push(current);
  }

  return batches;
}

export class ReviewRunner {
  private activeRuns = new Map<string, AbortController>();
  /** Everything under way, from the first write of a run to its last. */
  private unfinished = new Set<Promise<unknown>>();
  private isDisposed = false;

  constructor(
    private context: Pick<FeatureContext, 'createChatModel' | 'skills' | 'push'>,
    private store: CodeReviewStore
  ) {}

  cancelRun(runId: string): void {
    const controller = this.activeRuns.get(runId);
    if (controller) {
      controller.abort();
      this.activeRuns.delete(runId);
    }
  }

  /** Whether a review or a question is being answered. */
  isBusy(): boolean {
    return this.unfinished.size > 0;
  }

  /** Stops every run and waits for each to write how it ended. None starts afterwards. */
  async dispose(): Promise<void> {
    this.isDisposed = true;
    for (const controller of this.activeRuns.values()) {
      controller.abort();
    }

    this.activeRuns.clear();
    await settleWithin(this.unfinished);
  }

  private track<Result>(work: Promise<Result>): Promise<Result> {
    this.unfinished.add(work);
    const forget = () => void this.unfinished.delete(work);
    void work.then(forget, forget);

    return work;
  }

  private assertOpen(): void {
    if (this.isDisposed) {
      throw new Error('Code review has closed.');
    }
  }

  /** The controller of a new run. One made while closing is stopped already. */
  private controllerFor(runId: string): AbortController {
    const controller = new AbortController();
    this.activeRuns.set(runId, controller);
    if (this.isDisposed) {
      controller.abort();
    }

    return controller;
  }

  /** Runs a private multi-turn AI Q&A attached to a remote PR/MR thread or diff line. */
  startPrivateQuestion(input: {
    active: ActiveReviewContext;
    remoteThreadId?: string;
    parentNoteId?: string;
    filePath: string;
    side: DiffSide;
    line: number;
    question: string;
    modelRef?: string | null;
  }): Promise<{ runId: string; userNote: PrivateNote }> {
    return this.track(this.askPrivately(input));
  }

  private async askPrivately(input: Parameters<ReviewRunner['startPrivateQuestion']>[0]): Promise<{ runId: string; userNote: PrivateNote }> {
    this.assertOpen();
    const { active } = input;
    const sessionId = active.review.session.id;
    const runId = `qa-${randomUUID()}`;
    const userNote = await this.store.addPrivateNote({
      sessionId,
      remoteThreadId: input.remoteThreadId ?? null,
      parentNoteId: input.parentNoteId ?? null,
      filePath: input.filePath,
      side: input.side,
      line: input.line,
      role: 'user',
      body: input.question
    });

    const assistantNote = await this.store.addPrivateNote({
      sessionId,
      remoteThreadId: input.remoteThreadId ?? null,
      parentNoteId: input.parentNoteId ?? null,
      filePath: input.filePath,
      side: input.side,
      line: input.line,
      role: 'assistant',
      body: ''
    });

    const controller = this.controllerFor(runId);

    const answering = this.runPrivateQa(runId, active, input, assistantNote, controller.signal)
      .catch(async (e) => {
        if (!controller.signal.aborted) {
          const message = e instanceof Error ? e.message : String(e);
          await this.store.updatePrivateNote(assistantNote.id, { body: `Error: ${message}` });
          this.context.push(codeReviewContract, 'runError', { runId, sessionId, message });
        }
      })
      .finally(() => {
        this.activeRuns.delete(runId);
      });
    void this.track(answering);

    return { runId, userNote };
  }

  /** Runs an inline AI reply on a Local Git thread when the user mentions `@<persona>`. */
  answerLocalMention(input: { active: ActiveReviewContext; thread: CommentThread; question: string; modelRef?: string | null }): Promise<void> {
    return this.track(this.answerMention(input));
  }

  private async answerMention(input: Parameters<ReviewRunner['answerLocalMention']>[0]): Promise<void> {
    if (this.isDisposed) {
      return;
    }

    const runId = `local-qa-${randomUUID()}`;
    const controller = this.controllerFor(runId);

    try {
      const model = await this.context.createChatModel(input.modelRef);
      const file = input.active.review.files.find((entry) => entry.path === input.thread.filePath);
      const hunk = file ? extractHunkContext(file, input.thread.side, input.thread.lineStart, 25) : '';
      const history = input.thread.comments.map((comment) => `${comment.author}: ${comment.body}`).join('\n');
      const tools = this.buildReadOnlyTools(input.active, 4);

      const raw = await this.runToolLoop(
        model,
        tools,
        [new SystemMessage(INLINE_QA_PROMPT), new HumanMessage(`Diff context:\n${hunk}\n\nThread so far:\n${history}\n\nUser request:\n${input.question}`)],
        controller.signal
      );

      const { body } = splitSuggestedReply(raw);
      if (body && !controller.signal.aborted) {
        const updated = await this.store.replyLocalThread(input.thread.id, body, 'assistant');
        this.context.push(codeReviewContract, 'localCommentAdded', {
          sessionId: input.active.review.session.id,
          threadId: input.thread.id,
          thread: updated
        });
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        this.context.push(codeReviewContract, 'runError', {
          runId,
          sessionId: input.active.review.session.id,
          message: e instanceof Error ? e.message : String(e)
        });
      }
    } finally {
      this.activeRuns.delete(runId);
    }
  }

  /** Triggers an adaptive Full Diff Review (single-trace for <= 8 files / <= 10k tokens; parallel map-reduce for larger diffs). */
  startFullDiffReview(input: {
    active: ActiveReviewContext;
    modelRef?: string | null;
    skillIds?: string[];
    instructions?: string;
  }): Promise<{ runId: string }> {
    return this.track(this.beginFullDiffReview(input));
  }

  private async beginFullDiffReview(input: Parameters<ReviewRunner['startFullDiffReview']>[0]): Promise<{ runId: string }> {
    this.assertOpen();
    const sessionId = input.active.review.session.id;
    const run = await this.store.createReviewRun(sessionId);
    const controller = this.controllerFor(run.id);

    const reviewing = this.executeFullReview(run.id, input, controller.signal)
      .catch(async (e) => {
        const isCancelled = controller.signal.aborted;
        const message = e instanceof Error ? e.message : String(e);
        const finished = await this.store.finishReviewRun(run.id, isCancelled ? 'cancelled' : 'error', '', isCancelled ? undefined : message);
        this.context.push(codeReviewContract, 'reviewDone', { runId: run.id, sessionId, run: finished });
        if (!isCancelled) {
          this.context.push(codeReviewContract, 'runError', { runId: run.id, sessionId, message });
        }
      })
      .finally(() => {
        this.activeRuns.delete(run.id);
      });
    void this.track(reviewing);

    return { runId: run.id };
  }

  private async runPrivateQa(
    runId: string,
    active: ActiveReviewContext,
    input: { remoteThreadId?: string; parentNoteId?: string; filePath: string; side: DiffSide; line: number; question: string; modelRef?: string | null },
    assistantNote: PrivateNote,
    signal: AbortSignal
  ): Promise<void> {
    const sessionId = active.review.session.id;
    const model = await this.context.createChatModel(input.modelRef);
    const file = active.review.files.find((entry) => entry.path === input.filePath);
    const hunk = file ? extractHunkContext(file, input.side, input.line, 25) : '';
    const thread = input.remoteThreadId ? active.review.threads.find((entry) => entry.id === input.remoteThreadId) : undefined;
    const publicHistory = thread ? thread.comments.map((comment) => `${comment.author}: ${comment.body}`).join('\n') : '';

    const priorNotes = (await this.store.listPrivateNotes(sessionId)).filter(
      (note) =>
        note.id !== assistantNote.id &&
        (input.parentNoteId
          ? note.id === input.parentNoteId || note.parentNoteId === input.parentNoteId
          : input.remoteThreadId
            ? note.remoteThreadId === input.remoteThreadId
            : note.filePath === input.filePath && note.line === input.line)
    );

    const messages: BaseMessage[] = [
      new SystemMessage(INLINE_QA_PROMPT),
      new HumanMessage(
        [
          `Review: ${active.review.session.title}`,
          hunk ? `Diff context around line ${input.line}:\n${hunk}` : `File: ${input.filePath}, line ${input.line}`,
          publicHistory ? `Public comments on this thread:\n${publicHistory}` : ''
        ]
          .filter(Boolean)
          .join('\n\n')
      )
    ];

    for (const note of priorNotes) {
      if (!note.body.trim()) {
        continue;
      }

      messages.push(note.role === 'user' ? new HumanMessage(note.body) : new AIMessage(note.body));
    }

    const tools = this.buildReadOnlyTools(active, 4);
    const raw = await this.runToolLoop(model, tools, messages, signal, (delta) => {
      this.context.push(codeReviewContract, 'noteChunk', { runId, sessionId, noteId: assistantNote.id, delta });
    });

    if (signal.aborted) {
      await this.store.dismissPrivateNote(assistantNote.id);

      return;
    }

    const { body, suggestedReply } = splitSuggestedReply(raw);
    const saved = (await this.store.updatePrivateNote(assistantNote.id, { body: body || '(No response)', suggestedReply })) ?? assistantNote;
    this.context.push(codeReviewContract, 'noteDone', { runId, sessionId, note: saved });
  }

  private async executeFullReview(
    runId: string,
    input: { active: ActiveReviewContext; modelRef?: string | null; skillIds?: string[]; instructions?: string },
    signal: AbortSignal
  ): Promise<void> {
    const { active } = input;
    const sessionId = active.review.session.id;
    const reviewableFiles = active.review.files.filter((file) => !file.isBinary && file.hunks.length > 0);
    const totalFiles = reviewableFiles.length;

    if (totalFiles === 0) {
      const done = await this.store.finishReviewRun(runId, 'done', 'No text file changes to review.');
      this.context.push(codeReviewContract, 'reviewDone', { runId, sessionId, run: done });

      return;
    }

    this.context.push(codeReviewContract, 'reviewProgress', {
      runId,
      sessionId,
      analyzedFiles: 0,
      totalFiles,
      currentFile: reviewableFiles[0]?.path,
      phase: 'starting'
    });

    if (active.lookup?.ensureReady && !active.lookup.isReady?.()) {
      this.context.push(codeReviewContract, 'reviewProgress', {
        runId,
        sessionId,
        analyzedFiles: 0,
        totalFiles,
        currentFile: reviewableFiles[0]?.path,
        phase: 'syncing'
      });
      await active.lookup.ensureReady();
      if (signal.aborted) {
        const cancelled = await this.store.finishReviewRun(runId, 'cancelled', '');
        this.context.push(codeReviewContract, 'reviewDone', { runId, sessionId, run: cancelled });

        return;
      }
    }

    const model = await this.context.createChatModel(input.modelRef);
    const systemPrompt = this.buildReviewSystemPrompt(input.skillIds ?? [], input.instructions, active.review.session.repoPath);
    const totalTokens = estimateDiffTokens(reviewableFiles);
    const findings: PrivateNote[] = [];
    const perFileCount = new Map<string, number>();

    const recordFinding = async (finding: {
      filePath: string;
      side: DiffSide;
      line: number;
      severity: FindingSeverity;
      shortTitle: string;
      body: string;
      suggestedReply?: string;
    }): Promise<string> => {
      if (findings.length >= MAX_FINDINGS_TOTAL) {
        return 'Finding cap reached for this review.';
      }

      const file = reviewableFiles.find((entry) => entry.path === finding.filePath);
      if (!file) {
        return `Skipped: "${finding.filePath}" is not in the diff.`;
      }

      const fileCount = perFileCount.get(file.path) ?? 0;
      if (fileCount >= MAX_FINDINGS_PER_FILE) {
        return `Finding cap reached for ${file.path}.`;
      }

      const anchored = resolveDiffAnchor(file, finding.side, finding.line);
      if (!anchored) {
        return `Skipped: line ${finding.line} is not in ${file.path}'s diff.`;
      }

      perFileCount.set(file.path, fileCount + 1);
      const note = await this.store.addPrivateNote({
        sessionId,
        remoteThreadId: null,
        filePath: file.path,
        side: anchored.side,
        line: anchored.line,
        role: 'assistant',
        severity: finding.severity,
        shortTitle: finding.shortTitle.slice(0, 80),
        body: finding.body,
        suggestedReply: finding.suggestedReply?.trim() || finding.body
      });
      findings.push(note);
      this.context.push(codeReviewContract, 'reviewFinding', { runId, sessionId, note });

      return `Recorded finding on ${file.path}:${anchored.line}.`;
    };

    const existingCommentsSummary = this.formatExistingComments(active.review.threads);
    const manifest = this.formatPrManifest(active.review);
    let finalSummary = '';

    if (totalFiles <= SINGLE_TRACE_MAX_FILES && totalTokens <= SINGLE_TRACE_MAX_TOKENS) {
      this.context.push(codeReviewContract, 'reviewProgress', {
        runId,
        sessionId,
        analyzedFiles: 0,
        totalFiles,
        currentFile: reviewableFiles[0].path,
        phase: 'checking'
      });

      const reportTool = this.createReportFindingTool(recordFinding);
      const finishTool = tool(
        ({ summary }: { summary: string }) => {
          finalSummary = summary.trim();

          return 'Review finished.';
        },
        {
          name: 'finish_review',
          description: 'Finish the diff review with a crisp 2-3 sentence summary.',
          schema: z.object({ summary: z.string().min(1).max(1500) })
        }
      );

      const diffText = reviewableFiles.map(formatNumberedDiff).join('\n\n');
      const fallbackText = await this.runToolLoop(
        model,
        [...this.buildReadOnlyTools(active, 6), reportTool, finishTool],
        [
          new SystemMessage(systemPrompt),
          new HumanMessage([manifest, existingCommentsSummary, `Pre-numbered diff:\n\n${diffText}`].filter(Boolean).join('\n\n'))
        ],
        signal
      );

      if (!finalSummary) {
        finalSummary = fallbackText.trim() || this.defaultSummary(findings.length);
      }

      this.context.push(codeReviewContract, 'reviewProgress', {
        runId,
        sessionId,
        analyzedFiles: totalFiles,
        totalFiles,
        phase: 'synthesizing'
      });
    } else {
      const batches = groupFilesForMapReduce(reviewableFiles);
      let analyzedFiles = 0;
      const queue = [...batches];

      const worker = async () => {
        while (queue.length > 0 && !signal.aborted) {
          const batch = queue.shift();
          if (!batch) {
            break;
          }

          this.context.push(codeReviewContract, 'reviewProgress', {
            runId,
            sessionId,
            analyzedFiles,
            totalFiles,
            currentFile: batch[0]?.path,
            phase: 'checking'
          });

          const reportTool = this.createReportFindingTool(recordFinding);
          const batchDiff = batch.map(formatNumberedDiff).join('\n\n');
          await this.runToolLoop(
            model,
            [...this.buildReadOnlyTools(active, 4), reportTool],
            [
              new SystemMessage(systemPrompt),
              new HumanMessage(
                [
                  manifest,
                  existingCommentsSummary,
                  `Review this subset of files (${batch.map((file) => file.path).join(', ')}). Call report_finding for each real issue:\n\n${batchDiff}`
                ]
                  .filter(Boolean)
                  .join('\n\n')
              )
            ],
            signal
          );

          analyzedFiles += batch.length;
          this.context.push(codeReviewContract, 'reviewProgress', {
            runId,
            sessionId,
            analyzedFiles,
            totalFiles,
            currentFile: batch[batch.length - 1]?.path,
            phase: 'checking'
          });
        }
      };

      await Promise.all(Array.from({ length: Math.min(PARALLEL_CONCURRENCY, batches.length) }, () => worker()));

      if (!signal.aborted) {
        this.context.push(codeReviewContract, 'reviewProgress', {
          runId,
          sessionId,
          analyzedFiles: totalFiles,
          totalFiles,
          phase: 'synthesizing'
        });

        const notesList = findings
          .map((note) => `- [${note.severity ?? 'idea'}] ${note.filePath}:${note.line} — ${note.shortTitle ?? ''}: ${note.body}`)
          .join('\n');
        const synthesis = await this.runToolLoop(
          model,
          [],
          [
            new SystemMessage('Write a crisp 2-3 sentence summary of this code review based on the PR manifest and recorded findings. No fluff.'),
            new HumanMessage(`${manifest}\n\nRecorded findings (${findings.length}):\n${notesList || '(none)'}`)
          ],
          signal
        );
        finalSummary = synthesis.trim() || this.defaultSummary(findings.length);
      }
    }

    const status = signal.aborted ? 'cancelled' : 'done';
    const finished = await this.store.finishReviewRun(runId, status, finalSummary || this.defaultSummary(findings.length));
    this.context.push(codeReviewContract, 'reviewDone', { runId, sessionId, run: finished });
  }

  private buildReviewSystemPrompt(skillIds: readonly string[], instructions: string | undefined, repoPath: string | null): string {
    const parts: string[] = [BASE_REVIEW_MECHANICS];
    const skillBlocks: string[] = [];

    for (const id of skillIds) {
      try {
        const body = this.context.skills.read(id, repoPath).trim();
        if (body) {
          skillBlocks.push(`### Skill: ${id}\n${body}`);
        }
      } catch {
        // Quietly skip deleted or unavailable skills
      }
    }

    if (skillBlocks.length > 0) {
      parts.push(`## Review Guidelines (from selected skills)\n\n${skillBlocks.join('\n\n')}`);
    } else {
      parts.push(DEFAULT_CRITERIA);
    }

    if (instructions?.trim()) {
      parts.push(`## Extra focus requested by the reviewer\n${instructions.trim()}`);
    }

    return parts.join('\n\n');
  }

  private buildReadOnlyTools(active: ActiveReviewContext, maxCalls: number): StructuredToolInterface[] {
    let callsUsed = 0;
    const guardCall = () => {
      if (callsUsed >= maxCalls) {
        return `Tool lookup budget (${maxCalls}) reached. Finish with the context you have.`;
      }

      callsUsed++;

      return null;
    };

    const lookup = active.lookup;

    const readTool = tool(
      async ({ path, startLine, endLine }: { path: string; startLine: number; endLine: number }) => {
        const blocked = guardCall();
        if (blocked) {
          return blocked;
        }

        if (lookup) {
          return lookup.readFileRange(path, startLine, endLine);
        }

        if (active.review.session.repoPath) {
          return readLocalFileRange(active.review.session.repoPath, path, startLine, endLine, active.review.session.headRef);
        }

        if (active.fetchRemoteFile) {
          const content = await active.fetchRemoteFile(path);
          if (!content) {
            return '(file not found)';
          }

          const lines = content.replace(/\r\n/g, '\n').split('\n');
          const from = Math.max(1, startLine);
          const to = Math.min(lines.length, Math.max(from, endLine));

          return lines
            .slice(from - 1, to)
            .map((line, index) => `${String(from + index).padStart(4)} | ${line}`)
            .join('\n');
        }

        return '(file contents unavailable)';
      },
      {
        name: 'read_file_range',
        description: 'Read a range of lines from a file in the repository to verify surrounding logic or types.',
        schema: z.object({
          path: z.string().min(1),
          startLine: z.number().int().min(1),
          endLine: z.number().int().min(1)
        })
      }
    );

    const tools: StructuredToolInterface[] = [readTool];

    if (lookup) {
      tools.push(
        tool(
          async ({ query, glob }: { query: string; glob?: string }) => {
            const blocked = guardCall();
            if (blocked) {
              return blocked;
            }

            return lookup.searchCode(query, glob);
          },
          {
            name: 'search_code',
            description: 'Search the repository at the reviewed commit for callers, symbols, or related patterns.',
            schema: z.object({ query: z.string().min(1).max(200), glob: z.string().max(100).optional() })
          }
        ),
        tool(
          async ({ pattern }: { pattern: string }) => {
            const blocked = guardCall();
            if (blocked) {
              return blocked;
            }

            return lookup.findFiles(pattern);
          },
          {
            name: 'find_files',
            description: 'Find repository file paths matching a substring or glob pattern at the reviewed commit.',
            schema: z.object({ pattern: z.string().max(200) })
          }
        ),
        tool(
          async ({ path, startLine, endLine }: { path: string; startLine: number; endLine: number }) => {
            const blocked = guardCall();
            if (blocked) {
              return blocked;
            }

            return lookup.blameFile(path, startLine, endLine);
          },
          {
            name: 'git_blame',
            description: 'Check git blame for a range of lines in a file at the reviewed commit.',
            schema: z.object({
              path: z.string().min(1),
              startLine: z.number().int().min(1),
              endLine: z.number().int().min(1)
            })
          }
        )
      );
    } else if (active.review.session.repoPath) {
      const repoPath = active.review.session.repoPath;
      tools.push(
        tool(
          async ({ query, glob }: { query: string; glob?: string }) => {
            const blocked = guardCall();
            if (blocked) {
              return blocked;
            }

            return searchLocalRepo(repoPath, query, glob);
          },
          {
            name: 'search_code',
            description: 'Search the local repository for callers, symbols, or related patterns.',
            schema: z.object({ query: z.string().min(1).max(200), glob: z.string().max(100).optional() })
          }
        ),
        tool(
          async ({ path, startLine, endLine }: { path: string; startLine: number; endLine: number }) => {
            const blocked = guardCall();
            if (blocked) {
              return blocked;
            }

            return blameLocalFile(repoPath, path, startLine, endLine);
          },
          {
            name: 'git_blame',
            description: 'Check git blame for a range of lines in a local file.',
            schema: z.object({
              path: z.string().min(1),
              startLine: z.number().int().min(1),
              endLine: z.number().int().min(1)
            })
          }
        )
      );
    }

    return tools;
  }

  private createReportFindingTool(
    onReport: (finding: {
      filePath: string;
      side: DiffSide;
      line: number;
      severity: FindingSeverity;
      shortTitle: string;
      body: string;
      suggestedReply?: string;
    }) => string | Promise<string>
  ): StructuredToolInterface {
    return tool(
      async (input: { filePath: string; side: DiffSide; line: number; severity: FindingSeverity; shortTitle: string; body: string; suggestedReply?: string }) =>
        onReport(input),
      {
        name: 'report_finding',
        description: 'Record one concrete review finding anchored to a specific line in the diff.',
        schema: z.object({
          filePath: z.string().min(1),
          side: z.enum(['new', 'old']),
          line: z.number().int().min(1),
          severity: z.enum(['bug', 'idea']),
          shortTitle: z.string().min(1).max(80),
          body: z.string().min(1).max(2000),
          suggestedReply: z.string().max(2000).optional()
        })
      }
    );
  }

  private async runToolLoop(
    model: BaseLanguageModel,
    tools: readonly StructuredToolInterface[],
    initialMessages: BaseMessage[],
    signal: AbortSignal,
    onDelta?: (delta: string) => void
  ): Promise<string> {
    const messages: BaseMessage[] = [...initialMessages];
    const bindable = model as unknown as {
      bindTools?: (list: readonly StructuredToolInterface[]) => {
        invoke: (input: BaseMessage[], options?: { signal?: AbortSignal }) => Promise<AIMessage>;
        stream?: (input: BaseMessage[], options?: { signal?: AbortSignal }) => AsyncIterable<AIMessage>;
      };
      invoke: (input: BaseMessage[], options?: { signal?: AbortSignal }) => Promise<AIMessage>;
    };

    const runnable = tools.length > 0 && typeof bindable.bindTools === 'function' ? bindable.bindTools(tools) : bindable;
    const byName = new Map(tools.map((entry) => [entry.name, entry]));

    for (let step = 0; step < 10; step++) {
      if (signal.aborted) {
        return '';
      }

      const reply = await runnable.invoke(messages, { signal });
      messages.push(reply);

      const toolCalls = reply.tool_calls ?? [];
      if (toolCalls.length === 0) {
        const text = extractText(reply.content);
        if (text && onDelta) {
          onDelta(text);
        }

        return text;
      }

      for (const call of toolCalls) {
        if (signal.aborted) {
          return '';
        }

        const target = byName.get(call.name);
        let output = `Unknown tool: ${call.name}`;
        if (target) {
          try {
            const result = await target.invoke(call.args as Record<string, unknown>);
            output = typeof result === 'string' ? result : JSON.stringify(result);
          } catch (e) {
            output = `Error: ${e instanceof Error ? e.message : String(e)}`;
          }
        }

        messages.push(new ToolMessage({ content: output, tool_call_id: call.id ?? randomUUID() }));
      }
    }

    return '';
  }

  private formatPrManifest(review: LoadedReview): string {
    const statLines = review.files.map((file) => `- ${file.path} (${file.status}, +${file.additions} -${file.deletions})`).join('\n');

    return [
      `Review: ${review.session.title}`,
      `Branches: ${review.session.baseRef} <- ${review.session.headRef}`,
      review.description ? `Description:\n${review.description.slice(0, 2000)}` : '',
      `Changed files (${review.files.length}):\n${statLines}`
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  private formatExistingComments(threads: readonly CommentThread[]): string {
    if (threads.length === 0) {
      return '';
    }

    const lines = threads
      .filter((thread) => !thread.isResolved)
      .slice(0, 30)
      .map((thread) => {
        const first = thread.comments[0];

        return `- ${thread.filePath}:${thread.lineStart} (${first?.author ?? 'reviewer'}): ${(first?.body ?? '').slice(0, 180)}`;
      });

    return lines.length > 0 ? `Existing open comments (do not duplicate):\n${lines.join('\n')}` : '';
  }

  private defaultSummary(count: number): string {
    if (count === 0) {
      return 'No concrete issues found in this diff.';
    }

    return `Found ${count} review ${count === 1 ? 'note' : 'notes'} across the changed files.`;
  }
}
