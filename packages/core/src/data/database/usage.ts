// Token counts in the database.
import type { Selectable } from 'kysely';
import type { TokenTotals, UsageReport } from '@mempengy/shared/ipc';
import { formatModelRef } from '@mempengy/shared/model-ref';
import type { AppDb, TokenUsageTable } from '../../domains';
import type { ModelTokens, UsageCall, UsageData } from '../types';

type UsageRow = Selectable<TokenUsageTable>;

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

/** How many tokens each model call used. */
export class DatabaseUsage implements UsageData {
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

  async byModel(threadId: string): Promise<ModelTokens[]> {
    const rows = await this.db.selectFrom('token_usage').selectAll().where('thread_id', '=', threadId).execute();

    return totalsByModel(rows);
  }

  /** Forgets calls from more than a year ago, a little more than the longest range `daily` can show. */
  async prune(now = new Date()): Promise<void> {
    const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - MAX_DAYS).getTime();
    await this.db.deleteFrom('token_usage').where('at', '<', cutoff).execute();
  }

  async daily(days: number, nowMs = Date.now()): Promise<UsageReport> {
    const now = new Date(nowMs);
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
}
