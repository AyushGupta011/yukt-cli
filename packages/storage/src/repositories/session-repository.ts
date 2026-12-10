import { Database } from '../database.js';
import { SessionInfo, SessionStatus } from '@yukt/shared';

interface SessionRow {
  id: string;
  workspace: string;
  model: string;
  status: string;
  created_at: string;
  updated_at: string;
}

export class SessionRepository {
  constructor(private db: Database) {}

  create(session: Omit<SessionInfo, 'createdAt' | 'updatedAt'>): SessionInfo {
    const stmt = this.db.getDb().prepare(`
      INSERT INTO sessions (id, workspace, model, status, created_at, updated_at)
      VALUES (@id, @workspace, @model, @status, @createdAt, @updatedAt)
    `);

    const now = new Date();
    const createdSession: SessionInfo = {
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
    });

    return createdSession;
  }

  findById(id: string): SessionInfo | undefined {
    const stmt = this.db.getDb().prepare('SELECT * FROM sessions WHERE id = ?');
    const row = stmt.get(id) as SessionRow | undefined;

    if (!row) return undefined;

    return {
      id: row.id,
      workspace: row.workspace,
      model: row.model,
      status: row.status as SessionStatus,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  findRecent(limit: number = 10): SessionInfo[] {
    const stmt = this.db.getDb().prepare('SELECT * FROM sessions ORDER BY created_at DESC LIMIT ?');
    const rows = stmt.all(limit) as SessionRow[];

    return rows.map((row) => ({
      id: row.id,
      workspace: row.workspace,
      model: row.model,
      status: row.status as SessionStatus,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    }));
  }

  update(id: string, updates: Partial<SessionInfo>): void {
    const setClauses: string[] = [];
    const values: Record<string, unknown> = { id };

    if (updates.workspace !== undefined) { setClauses.push('workspace = @workspace'); values.workspace = updates.workspace; }
    if (updates.model !== undefined) { setClauses.push('model = @model'); values.model = updates.model; }
    if (updates.status !== undefined) { setClauses.push('status = @status'); values.status = updates.status; }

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
