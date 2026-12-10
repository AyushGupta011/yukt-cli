import { Database } from '../database.js';

export interface ToolCallRecord {
  id: string;
  sessionId: string;
  agentRunId?: string;
  toolName: string;
  input: string;
  output?: string;
  success: boolean;
  durationMs: number;
  createdAt: Date;
}

interface ToolCallRow {
  id: string;
  session_id: string;
  agent_run_id: string | null;
  tool_name: string;
  input: string;
  output: string | null;
  success: number;
  duration_ms: number;
  created_at: string;
}

export class ToolCallRepository {
  constructor(private db: Database) {}

  create(record: Omit<ToolCallRecord, 'createdAt'>): void {
    const stmt = this.db.getDb().prepare(`
      INSERT OR REPLACE INTO tool_calls (id, session_id, agent_run_id, tool_name, input, output, success, duration_ms, created_at)
      VALUES (@id, @sessionId, @agentRunId, @toolName, @input, @output, @success, @durationMs, @createdAt)
    `);

    stmt.run({
      ...record,
      agentRunId: record.agentRunId || null,
      output: record.output ?? null,
      success: record.success ? 1 : 0,
      createdAt: new Date().toISOString(),
    });
  }

  findById(id: string): ToolCallRecord | undefined {
    const row = this.db
      .getDb()
      .prepare('SELECT * FROM tool_calls WHERE id = ?')
      .get(id) as ToolCallRow | undefined;
    if (!row) return undefined;
    return {
      id: row.id,
      sessionId: row.session_id,
      agentRunId: row.agent_run_id || undefined,
      toolName: row.tool_name,
      input: row.input,
      output: row.output ?? undefined,
      success: row.success === 1,
      durationMs: row.duration_ms,
      createdAt: new Date(row.created_at),
    };
  }

  findBySessionId(sessionId: string): ToolCallRecord[] {
    const stmt = this.db.getDb().prepare('SELECT * FROM tool_calls WHERE session_id = ? ORDER BY rowid ASC');
    const rows = stmt.all(sessionId) as ToolCallRow[];

    return rows.map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      agentRunId: row.agent_run_id || undefined,
      toolName: row.tool_name,
      input: row.input,
      output: row.output ?? undefined,
      success: row.success === 1,
      durationMs: row.duration_ms,
      createdAt: new Date(row.created_at),
    }));
  }

  getAggregateStats(): { total: number; failed: number; errorRate: number } {
    const row = this.db.getDb().prepare(`
      SELECT
        COUNT(*) as total,
        SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) as failed
      FROM tool_calls
    `).get() as { total: number; failed: number | null } | undefined;
    const total = row?.total ?? 0;
    const failed = row?.failed ?? 0;
    return {
      total,
      failed,
      errorRate: total > 0 ? failed / total : 0,
    };
  }
}
