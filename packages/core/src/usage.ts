import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { BaseMessage, UsageMetadata } from '@langchain/core/messages';
import type { LLMResult } from '@langchain/core/outputs';
import type { Selectable } from 'kysely';
import type { TokenTotals, UsageReport } from '@mempengy/shared/ipc';
import { formatModelRef } from '@mempengy/shared/model-ref';
import type { AppDb, TokenUsageTable } from './domains';
import { runAsOwner } from './ownership';

type UsageRow = Selectable<TokenUsageTable>;

export interface UsageCall {
  threadId: string | null;
  provider: string;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reported: boolean;
}

const MAX_DAYS = 366;
/** What a token read from the provider's cache counts for against a budget: about what it costs, next to an uncached one. */
const CACHE_READ_WEIGHT = 0.1;
const two = (value: number) => String(value).padStart(2, '0');
const dayOf = (date: Date) => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
const none = (): TokenTotals => ({ input: 0, cached: 0, output: 0, calls: 0, unreported: 0 });

function add(totals: TokenTotals, row: UsageRow) {
  totals.input += Math.max(0, row.input - row.cache_read);
  totals.cached += row.cache_read;
  totals.output += row.output;
  totals.calls++;
  if (!row.reported) {
    totals.unreported++;
  }
}

type ModelTokens = UsageReport['models'][number];

const totalOf = (totals: TokenTotals) => totals.input + totals.cached + totals.output;

/** The calls added up by model, the model with the most tokens first. */
function totalsByModel(rows: UsageRow[]): ModelTokens[] {
  const byModel = new Map<string, ModelTokens>();
  for (const row of rows) {
    const key = formatModelRef({ provider: row.provider, id: row.model });
    let model = byModel.get(key);
    if (!model) {
      byModel.set(key, (model = { provider: row.provider, model: row.model, ...none() }));
    }

    add(model, row);
  }

  return [...byModel.values()].sort((left, right) => totalOf(right) - totalOf(left));
}

/** How many tokens each model call used, kept on this computer. Counts only: never what was said. */
export class UsageStore {
  constructor(private readonly db: AppDb) {}

  async record(call: UsageCall, at = Date.now()): Promise<void> {
    await this.db
      .insertInto('token_usage')
      .values({
        at,
        thread_id: call.threadId,
        provider: call.provider,
        model: call.model,
        input: call.input,
        output: call.output,
        cache_read: call.cacheRead,
        cache_write: call.cacheWrite,
        reported: call.reported ? 1 : 0
      })
      .execute();
  }

  /** What these chats have used of a budget since a time: tokens sent and written, with cached ones counted at `CACHE_READ_WEIGHT`. */
  async spentBy(threadIds: string[], since: number): Promise<number> {
    if (!threadIds.length) {
      return 0;
    }

    const rows = await this.db
      .selectFrom('token_usage')
      .select(['input', 'output', 'cache_read'])
      .where('thread_id', 'in', threadIds)
      .where('at', '>=', since)
      .execute();

    const total = rows.reduce((sum, row) => sum + Math.max(0, row.input - row.cache_read) + row.cache_read * CACHE_READ_WEIGHT + row.output, 0);

    return Math.round(total);
  }

  /** One chat's tokens by model, the largest first. */
  async byModel(threadId: string): Promise<ModelTokens[]> {
    const rows = await this.db.selectFrom('token_usage').selectAll().where('thread_id', '=', threadId).execute();

    return totalsByModel(rows);
  }

  /** Forgets calls from more than a year ago, a little more than the longest range `daily` can show. */
  async prune(now = new Date()): Promise<void> {
    const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - MAX_DAYS).getTime();
    await this.db.deleteFrom('token_usage').where('at', '<', cutoff).execute();
  }

  async daily(days: number, now = new Date()): Promise<UsageReport> {
    const count = Math.min(MAX_DAYS, Math.max(1, Math.floor(days) || 1));
    const byDay = new Map<string, TokenTotals>();
    // Stepping by calendar date, not by 24 hours, keeps the days right across a clock change.
    for (let back = count - 1; back >= 0; back--) {
      byDay.set(dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - back)), none());
    }

    const since = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (count - 1)).getTime();
    const rows = await this.db.selectFrom('token_usage').selectAll().where('at', '>=', since).execute();
    const inRange: UsageRow[] = [];
    for (const row of rows) {
      const day = byDay.get(dayOf(new Date(row.at)));
      if (!day) {
        continue;
      }

      add(day, row);
      inRange.push(row);
    }

    return { days: [...byDay].map(([day, totals]) => ({ day, ...totals })), models: totalsByModel(inRange) };
  }

  /**
   * A callback that records each call of one model. It never throws: a lost count must not break a reply. With `ownerId`, for a
   * registry that is one user's, every call is theirs, also one made with nobody acting. Without it the row is whoever's call it is.
   */
  // MERGE: each user's container passes its owner here.
  recorder(provider: string, model: string, ownerId?: string): BaseCallbackHandler {
    const record = (call: UsageCall) => (ownerId ? runAsOwner(ownerId, () => this.record(call)) : this.record(call));

    return new UsageRecorder(record, provider, model);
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
    private readonly record: (call: UsageCall) => Promise<void>,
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

  async handleLLMEnd(output: LLMResult, runId: string) {
    const threadId = this.threads.get(runId) ?? null;
    this.threads.delete(runId);
    try {
      await this.record({ threadId, provider: this.provider, model: this.model, ...tokensOf(output) });
    } catch (err) {
      console.warn('[usage] Could not record a model call:', err);
    }
  }
}
