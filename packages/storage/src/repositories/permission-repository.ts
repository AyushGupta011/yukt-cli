import { Database } from '../database.js';

export interface PermissionRecord {
  id: string;
  sessionId?: string;
  toolName: string;
  action: string;
  scope: string;
  createdAt: Date;
}

interface PermissionRow {
  id: string;
  session_id: string | null;
  tool_name: string;
  action: string;
  scope: string;
  created_at: string;
}

export class PermissionRepository {
  constructor(private db: Database) {}

  create(record: Omit<PermissionRecord, 'createdAt'>): void {
    const stmt = this.db.getDb().prepare(`
      INSERT INTO permissions (id, session_id, tool_name, action, scope, created_at)
      VALUES (@id, @sessionId, @toolName, @action, @scope, @createdAt)
    `);

    stmt.run({
      ...record,
      sessionId: record.sessionId || null,
      createdAt: new Date().toISOString(),
    });
  }

  findByTool(toolName: string, sessionId?: string): PermissionRecord[] {
    if (sessionId) {
      const stmt = this.db.getDb().prepare('SELECT * FROM permissions WHERE tool_name = ? AND (session_id = ? OR session_id IS NULL) ORDER BY created_at DESC');
      const rows = stmt.all(toolName, sessionId) as PermissionRow[];
      return this.mapRows(rows);
    } else {
      const stmt = this.db.getDb().prepare('SELECT * FROM permissions WHERE tool_name = ? AND session_id IS NULL ORDER BY created_at DESC');
      const rows = stmt.all(toolName) as PermissionRow[];
      return this.mapRows(rows);
    }
  }

  private mapRows(rows: PermissionRow[]): PermissionRecord[] {
    return rows.map((row) => ({
      id: row.id,
      sessionId: row.session_id || undefined,
      toolName: row.tool_name,
      action: row.action,
      scope: row.scope,
      createdAt: new Date(row.created_at),
    }));
  }
}
