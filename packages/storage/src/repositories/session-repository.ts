import { Database } from '../database.js';
import { SessionInfo, SessionStatus } from '@yukt/shared';

interface SessionRow {
  id: string;
  workspace: string;
  model: string;
  status: string;
  created_at: string;
  updated_at: string;
  metadata?: string | null;
}

export interface SessionRecord extends SessionInfo {
  metadata?: Record<string, unknown>;
}

export interface SessionListItem extends SessionRecord {
  messageCount: number;
  costUsd: number;
}

function parseMetadata(raw?: string | null): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function mapSessionRow(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    workspace: row.workspace,
    model: row.model,
    status: row.status as SessionStatus,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    metadata: parseMetadata(row.metadata),
  };
}

export class SessionRepository {
  constructor(private db: Database) {}

  create(session: Omit<SessionRecord, 'createdAt' | 'updatedAt'>): SessionRecord {
    const stmt = this.db.getDb().prepare(`
      INSERT INTO sessions (id, workspace, model, status, created_at, updated_at, metadata)
      VALUES (@id, @workspace, @model, @status, @createdAt, @updatedAt, @metadata)
    `);

    const now = new Date();
    const createdSession: SessionRecord = {
      ...session,
      createdAt: now,
      updatedAt: now,
    };

    stmt.run({
      id: createdSession.id,
      workspace: createdSession.workspace,
      model: createdSession.model,
      status: createdSession.status,
      createdAt: createdSession.createdAt.toISOString(),
      updatedAt: createdSession.updatedAt.toISOString(),
      metadata: createdSession.metadata ? JSON.stringify(createdSession.metadata) : null,
    });

    return createdSession;
  }

  findById(id: string): SessionRecord | undefined {
    const stmt = this.db.getDb().prepare('SELECT * FROM sessions WHERE id = ?');
    const row = stmt.get(id) as SessionRow | undefined;
    return row ? mapSessionRow(row) : undefined;
  }

  findRecent(limit: number = 10): SessionRecord[] {
    const stmt = this.db
      .getDb()
      .prepare('SELECT * FROM sessions ORDER BY updated_at DESC, rowid DESC LIMIT ?');
    const rows = stmt.all(limit) as SessionRow[];
    return rows.map(mapSessionRow);
  }

  findRecentWithStats(limit: number = 20): SessionListItem[] {
    const stmt = this.db.getDb().prepare(`
      SELECT
        s.*,
        (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count,
        COALESCE((SELECT SUM(u.cost_usd) FROM model_usage u WHERE u.session_id = s.id), 0) AS cost_usd
      FROM sessions s
      ORDER BY s.updated_at DESC, s.rowid DESC
      LIMIT ?
    `);
    const rows = stmt.all(limit) as Array<SessionRow & { message_count: number; cost_usd: number }>;
    return rows.map((row) => ({
      ...mapSessionRow(row),
      messageCount: row.message_count ?? 0,
      costUsd: row.cost_usd ?? 0,
    }));
  }

  countAll(): number {
    const row = this.db.getDb().prepare('SELECT COUNT(*) as cnt FROM sessions').get() as
      | { cnt: number }
      | undefined;
    return row?.cnt ?? 0;
  }

  update(id: string, updates: Partial<SessionRecord>): void {
    const setClauses: string[] = [];
    const values: Record<string, unknown> = { id };

    if (updates.workspace !== undefined) { setClauses.push('workspace = @workspace'); values.workspace = updates.workspace; }
    if (updates.model !== undefined) { setClauses.push('model = @model'); values.model = updates.model; }
    if (updates.status !== undefined) { setClauses.push('status = @status'); values.status = updates.status; }
    if (updates.metadata !== undefined) {
      setClauses.push('metadata = @metadata');
      values.metadata = JSON.stringify(updates.metadata);
    }

    setClauses.push('updated_at = @updatedAt');
    values.updatedAt = new Date().toISOString();

    if (setClauses.length === 1) return;

    const stmt = this.db.getDb().prepare(`UPDATE sessions SET ${setClauses.join(', ')} WHERE id = @id`);
    stmt.run(values);
  }

  delete(id: string): void {
    const stmt = this.db.getDb().prepare('DELETE FROM sessions WHERE id = ?');
    stmt.run(id);
  }
}
