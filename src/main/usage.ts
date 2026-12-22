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
/** What a token read from the provider's cache counts for against a budget: about what it costs, next to an uncached one. */
const CACHE_READ_WEIGHT = 0.1;
const two = (value: number) => String(value).padStart(2, '0');
const dayOf = (date: Date) => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
const none = (): TokenTotals => ({ input: 0, cached: 0, output: 0, calls: 0, unreported: 0 });

function add(totals: TokenTotals, row: typeof tokenUsage.$inferSelect) {
  totals.input += Math.max(0, row.input - row.cacheRead);
  totals.cached += row.cacheRead;
  totals.output += row.output;
  totals.calls++;
  if (!row.reported) {
    totals.unreported++;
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

  /** What these chats have used of a budget since a time: tokens sent and written, with cached ones counted at `CACHE_READ_WEIGHT`. */
  spentBy(threadIds: string[], since: number): number {
    if (!threadIds.length) {
      return 0;
    }

    const rows = this.orm
      .select({ input: tokenUsage.input, output: tokenUsage.output, cacheRead: tokenUsage.cacheRead })
      .from(tokenUsage)
      .where(and(inArray(tokenUsage.threadId, threadIds), gte(tokenUsage.at, since)))
      .all();

    const total = rows.reduce((sum, row) => sum + Math.max(0, row.input - row.cacheRead) + row.cacheRead * CACHE_READ_WEIGHT + row.output, 0);

    return Math.round(total);
  }

  /** Forgets calls from more than a year ago, a little more than the longest range `daily` can show. */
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

    const total = (totals: TokenTotals) => totals.input + totals.cached + totals.output;

    return { days: [...byDay].map(([day, totals]) => ({ day, ...totals })), models: [...byModel.values()].sort((left, right) => total(right) - total(left)) };
  }

  /** A callback that records each call of one model. It never throws: a lost count must not break a reply. */
  recorder(provider: string, model: string): BaseCallbackHandler {
    return new UsageRecorder(this, provider, model);
  }
}

/** The token counts of a model call, zero where the provider did not say. */
function tokensOf(output: LLMResult) {
  const generation = output.generations[0]?.[0] as { message?: { usage_metadata?: UsageMetadata } } | undefined;
  const usage = generation?.message?.usage_metadata;

  return {
    input: usage?.input_tokens ?? 0,
    output: usage?.output_tokens ?? 0,
    cacheRead: usage?.input_token_details?.cache_read ?? 0,
    cacheWrite: usage?.input_token_details?.cache_creation ?? 0,
    reported: !!usage && usage.input_tokens + usage.output_tokens > 0
  };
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

  // oxlint-disable-next-line max-params -- LangChain's callback signature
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
      this.store.record({ threadId, provider: this.provider, model: this.model, ...tokensOf(output) });
    } catch (err) {
      console.warn('[usage] Could not record a model call:', err);
    }
  }
}
