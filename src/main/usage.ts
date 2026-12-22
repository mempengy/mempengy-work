import type { DatabaseSync } from 'node:sqlite';
import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { BaseMessage, UsageMetadata } from '@langchain/core/messages';
import type { LLMResult } from '@langchain/core/outputs';
import { and, gte, inArray, lt } from 'drizzle-orm';
import type { TokenTotals, UsageReport } from '../shared/ipc';
import { orm } from './migrations';
import { tokenUsage } from './schema';
import { formatModelRef } from '../shared/model-ref';

type Call = Omit<typeof tokenUsage.$inferInsert, 'id' | 'at'>;

const MAX_DAYS = 366;
const two = (n: number) => String(n).padStart(2, '0');
const dayOf = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const none = (): TokenTotals => ({ input: 0, cached: 0, output: 0, calls: 0, unreported: 0 });

function add(t: TokenTotals, row: typeof tokenUsage.$inferSelect) {
  t.input += Math.max(0, row.input - row.cacheRead);
  t.cached += row.cacheRead;
  t.output += row.output;
  t.calls++;
  if (!row.reported) {
    t.unreported++;
  }
}

/** How many tokens each model call used, kept on this computer. Counts only: never what was said. */
export class UsageStore {
  private orm;

  constructor(db: DatabaseSync) {
    this.orm = orm(db);
  }

  record(call: Call, at = Date.now()) {
    this.orm
      .insert(tokenUsage)
      .values({ ...call, at })
      .run();
  }

  /** Forgets calls from more than a year ago, a little more than the longest range `daily` can show. */
  /** Tokens sent and written by these chats since a time: what a huddle has spent so far. */
  spentBy(threadIds: string[], since: number): number {
    if (!threadIds.length) {
      return 0;
    }

    const rows = this.orm
      .select({ input: tokenUsage.input, output: tokenUsage.output })
      .from(tokenUsage)
      .where(and(inArray(tokenUsage.threadId, threadIds), gte(tokenUsage.at, since)))
      .all();

    return rows.reduce((n, r) => n + r.input + r.output, 0);
  }

  prune(now = new Date()) {
    const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - MAX_DAYS).getTime();
    this.orm.delete(tokenUsage).where(lt(tokenUsage.at, cutoff)).run();
  }

  daily(days: number, now = new Date()): UsageReport {
    const count = Math.min(MAX_DAYS, Math.max(1, Math.floor(days) || 1));
    const byDay = new Map<string, TokenTotals>();
    // Stepping by calendar date, not by 24 hours, keeps the days right across a clock change.
    for (let back = count - 1; back >= 0; back--) {
      byDay.set(dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - back)), none());
    }

    const since = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (count - 1)).getTime();
    const byModel = new Map<string, TokenTotals & { provider: string; model: string }>();
    for (const row of this.orm.select().from(tokenUsage).where(gte(tokenUsage.at, since)).all()) {
      const day = byDay.get(dayOf(new Date(row.at)));
      if (!day) {
        continue;
      }

      add(day, row);
      const key = formatModelRef({ provider: row.provider, id: row.model });
      let model = byModel.get(key);
      if (!model) {
        byModel.set(key, (model = { provider: row.provider, model: row.model, ...none() }));
      }

      add(model, row);
    }

    const total = (t: TokenTotals) => t.input + t.cached + t.output;

    return { days: [...byDay].map(([day, t]) => ({ day, ...t })), models: [...byModel.values()].sort((a, b) => total(b) - total(a)) };
  }

  /** A callback that records each call of one model. It never throws: a lost count must not break a reply. */
  recorder(provider: string, model: string): BaseCallbackHandler {
    return new UsageRecorder(this, provider, model);
  }
}

class UsageRecorder extends BaseCallbackHandler {
  name = 'token-usage';
  awaitHandlers = true;
  private threads = new Map<string, string>(); // run id -> chat, from the call's start to its end

  constructor(
    private readonly store: UsageStore,
    private readonly provider: string,
    private readonly model: string
  ) {
    super();
  }

  handleChatModelStart(
    _llm: unknown,
    _messages: BaseMessage[][],
    runId: string,
    _parent?: string,
    _extra?: Record<string, unknown>,
    _tags?: string[],
    metadata?: Record<string, unknown>
  ) {
    if (typeof metadata?.thread_id === 'string') {
      this.threads.set(runId, metadata.thread_id);
    }
  }

  handleLLMError(_error: unknown, runId: string) {
    this.threads.delete(runId);
  }

  handleLLMEnd(output: LLMResult, runId: string) {
    const threadId = this.threads.get(runId) ?? null;
    this.threads.delete(runId);
    try {
      const generation = output.generations[0]?.[0] as { message?: { usage_metadata?: UsageMetadata } } | undefined;
      const usage = generation?.message?.usage_metadata;
      this.store.record({
        threadId,
        provider: this.provider,
        model: this.model,
        input: usage?.input_tokens ?? 0,
        output: usage?.output_tokens ?? 0,
        cacheRead: usage?.input_token_details?.cache_read ?? 0,
        cacheWrite: usage?.input_token_details?.cache_creation ?? 0,
        reported: !!usage && usage.input_tokens + usage.output_tokens > 0
      });
    } catch (err) {
      console.warn('[usage] Could not record a model call:', err);
    }
  }
}
