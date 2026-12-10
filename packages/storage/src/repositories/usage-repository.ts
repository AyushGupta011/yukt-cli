import { Database } from '../database.js';

export interface UsageRecord {
  id: string;
  sessionId: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd?: number | null;
  costKnown?: boolean;
  latencyMs: number;
  createdAt: Date;
}

export interface ProviderUsageSummary {
  provider: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
  unknownCostCalls: number;
  avgLatencyMs: number;
}

interface AggregatedUsageRow {
  in_t: number | null;
  out_t: number | null;
  lat: number | null;
  cost_t: number | null;
  unknown_cnt: number | null;
}

export class UsageRepository {
  constructor(private db: Database) {}

  create(record: Omit<UsageRecord, 'createdAt'>): void {
    const stmt = this.db.getDb().prepare(`
      INSERT INTO model_usage (id, session_id, provider, model, input_tokens, output_tokens, cost_usd, cost_known, latency_ms, created_at)
      VALUES (@id, @sessionId, @provider, @model, @inputTokens, @outputTokens, @costUsd, @costKnown, @latencyMs, @createdAt)
    `);

    stmt.run({
      id: record.id,
      sessionId: record.sessionId,
      provider: record.provider,
      model: record.model,
      inputTokens: record.inputTokens,
      outputTokens: record.outputTokens,
      costUsd: record.costUsd ?? null,
      costKnown: record.costKnown === false ? 0 : 1,
      latencyMs: record.latencyMs,
      createdAt: new Date().toISOString(),
    });
  }

  getAggregatedUsage(sessionId: string): {
    inputTokens: number;
    outputTokens: number;
    totalLatency: number;
    costUsd: number;
    hasUnknownCost: boolean;
  } {
    const stmt = this.db.getDb().prepare(`
      SELECT
        SUM(input_tokens) as in_t,
        SUM(output_tokens) as out_t,
        SUM(latency_ms) as lat,
        SUM(COALESCE(cost_usd, 0)) as cost_t,
        SUM(CASE WHEN cost_known = 0 THEN 1 ELSE 0 END) as unknown_cnt
      FROM model_usage
      WHERE session_id = ?
    `);
    const result = stmt.get(sessionId) as AggregatedUsageRow | undefined;

    return {
      inputTokens: result?.in_t || 0,
      outputTokens: result?.out_t || 0,
      totalLatency: result?.lat || 0,
      costUsd: result?.cost_t || 0,
      hasUnknownCost: (result?.unknown_cnt || 0) > 0,
    };
  }

  getOverallStats(): {
    totalCalls: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    costUsd: number;
    unknownCostCalls: number;
    byProvider: ProviderUsageSummary[];
  } {
    const overall = this.db.getDb().prepare(`
      SELECT
        COUNT(*) as calls,
        SUM(input_tokens) as in_t,
        SUM(output_tokens) as out_t,
        SUM(COALESCE(cost_usd, 0)) as cost_t,
        SUM(CASE WHEN cost_known = 0 THEN 1 ELSE 0 END) as unknown_cnt
      FROM model_usage
    `).get() as (AggregatedUsageRow & { calls: number }) | undefined;

    const rows = this.db.getDb().prepare(`
      SELECT
        provider,
        COUNT(*) as calls,
        SUM(input_tokens) as in_t,
        SUM(output_tokens) as out_t,
        SUM(COALESCE(cost_usd, 0)) as cost_t,
        SUM(CASE WHEN cost_known = 0 THEN 1 ELSE 0 END) as unknown_cnt,
        AVG(latency_ms) as avg_lat
      FROM model_usage
      GROUP BY provider
      ORDER BY calls DESC
    `).all() as Array<{
      provider: string;
      calls: number;
      in_t: number | null;
      out_t: number | null;
      cost_t: number | null;
      unknown_cnt: number | null;
      avg_lat: number | null;
    }>;

    const inputTokens = overall?.in_t || 0;
    const outputTokens = overall?.out_t || 0;

    return {
      totalCalls: overall?.calls || 0,
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      costUsd: overall?.cost_t || 0,
      unknownCostCalls: overall?.unknown_cnt || 0,
      byProvider: rows.map((r) => {
        const pIn = r.in_t || 0;
        const pOut = r.out_t || 0;
        return {
          provider: r.provider,
          calls: r.calls,
          inputTokens: pIn,
          outputTokens: pOut,
          totalTokens: pIn + pOut,
          costUsd: r.cost_t || 0,
          unknownCostCalls: r.unknown_cnt || 0,
          avgLatencyMs: Math.round(r.avg_lat || 0),
        };
      }),
    };
  }
}
