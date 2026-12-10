import { Database } from '../database.js';

export interface AgentRunRecord {
  id: string;
  sessionId: string;
  agentId: string;
  agentName: string;
  status: string;
  input: string;
  output?: string;
  tokensInput?: number;
  tokensOutput?: number;
  steps?: number;
  costUsd?: number | null;
  durationMs?: number;
  createdAt: Date;
}

interface AgentRunRow {
  id: string;
  session_id: string;
  agent_id: string;
  agent_name: string;
  status: string;
  input: string;
  output: string | null;
  tokens_input: number | null;
  tokens_output: number | null;
  steps: number | null;
  cost_usd: number | null;
  duration_ms: number | null;
  created_at: string;
}

export class AgentRunRepository {
  constructor(private db: Database) {}

  create(run: Omit<AgentRunRecord, 'createdAt'>): void {
    const stmt = this.db.getDb().prepare(`
      INSERT INTO agent_runs (id, session_id, agent_id, agent_name, status, input, output, tokens_input, tokens_output, steps, cost_usd, duration_ms, created_at)
      VALUES (@id, @sessionId, @agentId, @agentName, @status, @input, @output, @tokensInput, @tokensOutput, @steps, @costUsd, @durationMs, @createdAt)
    `);

    stmt.run({
      ...run,
      output: run.output || null,
      tokensInput: run.tokensInput ?? null,
      tokensOutput: run.tokensOutput ?? null,
      steps: run.steps ?? 0,
      costUsd: run.costUsd ?? null,
      durationMs: run.durationMs ?? null,
      createdAt: new Date().toISOString(),
    });
  }

  update(id: string, updates: Partial<Omit<AgentRunRecord, 'id' | 'sessionId' | 'createdAt'>>): void {
    const setClauses: string[] = [];
    const values: Record<string, unknown> = { id };

    if (updates.status !== undefined) { setClauses.push('status = @status'); values.status = updates.status; }
    if (updates.output !== undefined) { setClauses.push('output = @output'); values.output = updates.output; }
    if (updates.tokensInput !== undefined) { setClauses.push('tokens_input = @tokensInput'); values.tokensInput = updates.tokensInput; }
    if (updates.tokensOutput !== undefined) { setClauses.push('tokens_output = @tokensOutput'); values.tokensOutput = updates.tokensOutput; }
    if (updates.steps !== undefined) { setClauses.push('steps = @steps'); values.steps = updates.steps; }
    if (updates.costUsd !== undefined) { setClauses.push('cost_usd = @costUsd'); values.costUsd = updates.costUsd; }
    if (updates.durationMs !== undefined) { setClauses.push('duration_ms = @durationMs'); values.durationMs = updates.durationMs; }

    if (setClauses.length === 0) return;

    const stmt = this.db.getDb().prepare(`UPDATE agent_runs SET ${setClauses.join(', ')} WHERE id = @id`);
    stmt.run(values);
  }

  findBySessionId(sessionId: string): AgentRunRecord[] {
    const stmt = this.db.getDb().prepare('SELECT * FROM agent_runs WHERE session_id = ? ORDER BY rowid ASC');
    const rows = stmt.all(sessionId) as AgentRunRow[];

    return rows.map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      agentId: row.agent_id,
      agentName: row.agent_name,
      status: row.status,
      input: row.input,
      output: row.output ?? undefined,
      tokensInput: row.tokens_input ?? undefined,
      tokensOutput: row.tokens_output ?? undefined,
      steps: row.steps ?? undefined,
      costUsd: row.cost_usd ?? undefined,
      durationMs: row.duration_ms ?? undefined,
      createdAt: new Date(row.created_at),
    }));
  }

  getAverageSteps(): number {
    const row = this.db.getDb().prepare(`
      SELECT AVG(steps) as avg_steps FROM agent_runs WHERE steps IS NOT NULL AND steps > 0
    `).get() as { avg_steps: number | null } | undefined;
    return row?.avg_steps ?? 0;
  }
}
