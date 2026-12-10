import { Database } from '../database.js';

export interface UsageRecord {
  id: string;
  sessionId: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  createdAt: Date;
}

interface AggregatedUsageRow {
  in_t: number | null;
  out_t: number | null;
  lat: number | null;
}

export class UsageRepository {
  constructor(private db: Database) {}

  create(record: Omit<UsageRecord, 'createdAt'>): void {
    const stmt = this.db.getDb().prepare(`
      INSERT INTO model_usage (id, session_id, provider, model, input_tokens, output_tokens, latency_ms, created_at)
      VALUES (@id, @sessionId, @provider, @model, @inputTokens, @outputTokens, @latencyMs, @createdAt)
    `);

    stmt.run({
      ...record,
      createdAt: new Date().toISOString(),
    });
  }

  getAggregatedUsage(sessionId: string): { inputTokens: number; outputTokens: number; totalLatency: number } {
    const stmt = this.db.getDb().prepare(`
      SELECT SUM(input_tokens) as in_t, SUM(output_tokens) as out_t, SUM(latency_ms) as lat
      FROM model_usage
      WHERE session_id = ?
    `);
    const result = stmt.get(sessionId) as AggregatedUsageRow | undefined;

    return {
      inputTokens: result?.in_t || 0,
      outputTokens: result?.out_t || 0,
      totalLatency: result?.lat || 0,
    };
  }
}
